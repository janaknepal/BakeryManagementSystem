import { Inject, Injectable } from '@nestjs/common';
import { aliasedTable, and, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config';
import { DB, type Database } from '../../db/client';
import { items, outlets, stockTransferLines, stockTransferReceiptLines, stockTransferReceipts, stockTransfers, users } from '../../db/schema';
import { Actor, assertOwner, canAccessOutlet, isOwner, outletScope } from '../../common/actor';
import { audit, notifyOwners } from '../../common/audit';
import { businessDate } from '../../common/business-time';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { documentNumber } from '../../common/sequence';
import { getOutletOrThrow } from '../inventory/inventory.service';
import { applyStockMovements } from '../inventory/stock-ledger';

type TransferStatus = (typeof stockTransfers.$inferSelect)['status'];

/**
 * Transfer life cycle:
 *   REQUESTED (by receiving outlet) | DRAFT (by sending outlet)
 *     -> DISPATCHED      sending outlet stock goes down (goods are "in transit")
 *     -> PARTIALLY_RECEIVED / RECEIVED   receiving outlet stock goes up by what actually arrived
 *     -> CLOSED_SHORT    owner writes off what never arrived (transit loss)
 *   REQUESTED | DRAFT -> CANCELLED
 * Quantities sent are fixed at creation and protected by a DB trigger.
 */
@Injectable()
export class TransfersService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async create(actor: Actor, input: { fromOutletId: string; toOutletId: string; notes?: string; lines: { itemId: string; quantity: number }[] }) {
    if (input.fromOutletId === input.toOutletId) throw badRequest('Choose two different outlets.');
    let status: TransferStatus;
    if (canAccessOutlet(actor, input.fromOutletId)) status = 'DRAFT';
    else if (canAccessOutlet(actor, input.toOutletId)) status = 'REQUESTED';
    else throw forbidden('You cannot create transfers for these outlets.', 'OUTLET_FORBIDDEN');

    const from = await getOutletOrThrow(this.db, input.fromOutletId);
    const to = await getOutletOrThrow(this.db, input.toOutletId);
    const ids = input.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw badRequest('Each item may appear only once per transfer.');
    const found = await this.db.select({ id: items.id, type: items.type }).from(items).where(and(inArray(items.id, ids), eq(items.isActive, true)));
    if (found.length !== ids.length) throw badRequest('One or more items do not exist or are inactive.');
    if (!isOwner(actor) && found.some((i) => i.type !== 'PRODUCT')) throw forbidden('Cashiers can only transfer products.');

    const id = await this.db.transaction(async (tx) => {
      const transferNo = await documentNumber(tx, 'T', from.code, businessDate(this.config.businessTimezone).slice(0, 4));
      const [t] = await tx
        .insert(stockTransfers)
        .values({ transferNo, fromOutletId: from.id, toOutletId: to.id, status, notes: input.notes ?? null, createdById: actor.userId })
        .returning();
      await tx.insert(stockTransferLines).values(input.lines.map((l) => ({ transferId: t.id, itemId: l.itemId, quantitySent: l.quantity })));
      await audit(tx, actor, { action: status === 'REQUESTED' ? 'TRANSFER_REQUESTED' : 'TRANSFER_CREATED', entityType: 'stock_transfer', entityId: t.id, outletId: from.id, after: { transferNo, status, lines: input.lines } });
      if (status === 'REQUESTED') {
        await notifyOwners(tx, 'INFO', 'Stock requested', `${to.name} requested ${input.lines.length} item(s) from ${from.name} (${transferNo}).`);
      }
      return t.id;
    });
    return this.get(actor, id);
  }

  /** Locks the transfer row for the rest of the transaction (serialises dispatch/receive/close). */
  private async lock(tx: Database, id: string) {
    const [t] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, id)).for('update');
    if (!t) throw notFound('Transfer');
    return t;
  }

  async dispatch(actor: Actor, id: string) {
    await this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (!canAccessOutlet(actor, t.fromOutletId)) throw forbidden('Only the sending outlet can dispatch this transfer.', 'OUTLET_FORBIDDEN');
      if (t.status !== 'DRAFT' && t.status !== 'REQUESTED') throw conflict('INVALID_STATE', `A ${t.status} transfer cannot be dispatched.`);
      const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id));
      await applyStockMovements(
        tx,
        actor.userId,
        lines.map((l) => ({ outletId: t.fromOutletId, itemId: l.itemId, delta: -l.quantitySent, type: 'TRANSFER_OUT' as const, referenceType: 'stock_transfer', referenceId: t.id, note: t.transferNo })),
      );
      await tx.update(stockTransfers).set({ status: 'DISPATCHED', dispatchedById: actor.userId, dispatchedAt: new Date() }).where(eq(stockTransfers.id, id));
      await audit(tx, actor, { action: 'TRANSFER_DISPATCHED', entityType: 'stock_transfer', entityId: id, outletId: t.fromOutletId, before: { status: t.status }, after: { status: 'DISPATCHED' } });
    });
    return this.get(actor, id);
  }

  async cancel(actor: Actor, id: string, reason: string) {
    await this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id);
      const allowed = canAccessOutlet(actor, t.fromOutletId) || (t.status === 'REQUESTED' && canAccessOutlet(actor, t.toOutletId));
      if (!allowed) throw forbidden('You cannot cancel this transfer.', 'OUTLET_FORBIDDEN');
      if (t.status !== 'DRAFT' && t.status !== 'REQUESTED') {
        throw conflict('INVALID_STATE', 'Only requested or draft transfers can be cancelled. Dispatched goods must be received or closed short.');
      }
      await tx.update(stockTransfers).set({ status: 'CANCELLED', closedById: actor.userId, closedAt: new Date(), closeReason: reason }).where(eq(stockTransfers.id, id));
      await audit(tx, actor, { action: 'TRANSFER_CANCELLED', entityType: 'stock_transfer', entityId: id, outletId: t.fromOutletId, before: { status: t.status }, after: { status: 'CANCELLED', reason } });
    });
    return this.get(actor, id);
  }

  /**
   * Records goods arriving. Can be called several times (partial receipts). Without `lines`,
   * receives everything still outstanding. Receiving more than is outstanding is rejected.
   */
  async receive(actor: Actor, id: string, input: { note?: string; lines?: { lineId: string; quantity: number }[] }) {
    await this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (!canAccessOutlet(actor, t.toOutletId)) throw forbidden('Only the receiving outlet can receive this transfer.', 'OUTLET_FORBIDDEN');
      if (t.status !== 'DISPATCHED' && t.status !== 'PARTIALLY_RECEIVED') throw conflict('INVALID_STATE', `A ${t.status} transfer cannot be received.`);
      const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id));
      const outstanding = new Map(lines.map((l) => [l.id, l.quantitySent - l.quantityReceived - l.quantityWrittenOff]));

      const requested = input.lines
        ? input.lines.filter((l) => l.quantity > 0)
        : lines.map((l) => ({ lineId: l.id, quantity: outstanding.get(l.id)! })).filter((l) => l.quantity > 0);
      if (input.lines && new Set(input.lines.map((l) => l.lineId)).size !== input.lines.length) throw badRequest('Each line may appear only once.');
      if (requested.length === 0) throw badRequest('Enter at least one quantity received.');
      for (const r of requested) {
        const left = outstanding.get(r.lineId);
        if (left === undefined) throw badRequest('A line does not belong to this transfer.');
        if (r.quantity > left) throw conflict('OVER_RECEIPT', `Cannot receive ${r.quantity}; only ${left} outstanding on this line.`, { lineId: r.lineId, outstanding: left });
      }

      const [receipt] = await tx.insert(stockTransferReceipts).values({ transferId: id, receivedById: actor.userId, note: input.note ?? null }).returning();
      await tx.insert(stockTransferReceiptLines).values(requested.map((r) => ({ receiptId: receipt.id, transferLineId: r.lineId, quantity: r.quantity })));
      for (const r of requested) {
        await tx
          .update(stockTransferLines)
          .set({ quantityReceived: sql`${stockTransferLines.quantityReceived} + ${r.quantity}` })
          .where(eq(stockTransferLines.id, r.lineId));
        outstanding.set(r.lineId, outstanding.get(r.lineId)! - r.quantity);
      }
      const itemByLine = new Map(lines.map((l) => [l.id, l.itemId]));
      await applyStockMovements(
        tx,
        actor.userId,
        requested.map((r) => ({ outletId: t.toOutletId, itemId: itemByLine.get(r.lineId)!, delta: r.quantity, type: 'TRANSFER_IN' as const, referenceType: 'stock_transfer', referenceId: t.id, note: t.transferNo })),
      );
      const complete = [...outstanding.values()].every((v) => v === 0);
      const status: TransferStatus = complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
      await tx.update(stockTransfers).set({ status, closedAt: complete ? new Date() : null, closedById: complete ? actor.userId : null }).where(eq(stockTransfers.id, id));
      await audit(tx, actor, { action: 'TRANSFER_RECEIVED', entityType: 'stock_transfer', entityId: id, outletId: t.toOutletId, before: { status: t.status }, after: { status, receiptId: receipt.id, lines: requested } });
      if (!complete && !isOwner(actor)) {
        await notifyOwners(tx, 'WARNING', 'Partial transfer receipt', `${t.transferNo}: received in part by ${actor.fullName}. Some goods are still outstanding.`);
      }
    });
    return this.get(actor, id);
  }

  /** Owner: accept that the outstanding goods will not arrive (transit loss / damage). */
  async closeShort(actor: Actor, id: string, reason: string) {
    assertOwner(actor);
    await this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id);
      if (t.status !== 'DISPATCHED' && t.status !== 'PARTIALLY_RECEIVED') throw conflict('INVALID_STATE', `A ${t.status} transfer cannot be closed short.`);
      const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id));
      const writeOffs = lines.map((l) => ({ lineId: l.id, itemId: l.itemId, quantity: l.quantitySent - l.quantityReceived - l.quantityWrittenOff })).filter((w) => w.quantity > 0);
      for (const w of writeOffs) {
        await tx.update(stockTransferLines).set({ quantityWrittenOff: sql`${stockTransferLines.quantityWrittenOff} + ${w.quantity}` }).where(eq(stockTransferLines.id, w.lineId));
      }
      await tx.update(stockTransfers).set({ status: 'CLOSED_SHORT', closedById: actor.userId, closedAt: new Date(), closeReason: reason }).where(eq(stockTransfers.id, id));
      await audit(tx, actor, { action: 'TRANSFER_CLOSED_SHORT', entityType: 'stock_transfer', entityId: id, outletId: t.toOutletId, before: { status: t.status }, after: { status: 'CLOSED_SHORT', reason, writeOffs } });
    });
    return this.get(actor, id);
  }

  async list(actor: Actor, f: { outletId?: string; status?: TransferStatus[]; limit: number; offset: number }) {
    const scope = outletScope(actor, f.outletId);
    const fromO = aliasedTable(outlets, 'from_o');
    const toO = aliasedTable(outlets, 'to_o');
    const conds: SQL[] = [];
    if (scope) conds.push(or(inArray(stockTransfers.fromOutletId, scope), inArray(stockTransfers.toOutletId, scope))!);
    if (f.status?.length) conds.push(inArray(stockTransfers.status, f.status));
    return this.db
      .select({
        id: stockTransfers.id,
        transferNo: stockTransfers.transferNo,
        status: stockTransfers.status,
        fromOutletId: stockTransfers.fromOutletId,
        fromOutletName: fromO.name,
        toOutletId: stockTransfers.toOutletId,
        toOutletName: toO.name,
        notes: stockTransfers.notes,
        createdBy: users.fullName,
        createdAt: stockTransfers.createdAt,
        dispatchedAt: stockTransfers.dispatchedAt,
        closedAt: stockTransfers.closedAt,
        lineCount: sql<number>`(select count(*) from stock_transfer_lines l where l.transfer_id = ${stockTransfers.id})::int`,
        totalSent: sql<number>`(select coalesce(sum(quantity_sent),0) from stock_transfer_lines l where l.transfer_id = ${stockTransfers.id})::int`,
        totalReceived: sql<number>`(select coalesce(sum(quantity_received),0) from stock_transfer_lines l where l.transfer_id = ${stockTransfers.id})::int`,
      })
      .from(stockTransfers)
      .innerJoin(fromO, eq(fromO.id, stockTransfers.fromOutletId))
      .innerJoin(toO, eq(toO.id, stockTransfers.toOutletId))
      .innerJoin(users, eq(users.id, stockTransfers.createdById))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(stockTransfers.createdAt))
      .limit(f.limit)
      .offset(f.offset);
  }

  async get(actor: Actor, id: string) {
    const [t] = await this.db.select().from(stockTransfers).where(eq(stockTransfers.id, id));
    if (!t) throw notFound('Transfer');
    if (!canAccessOutlet(actor, t.fromOutletId) && !canAccessOutlet(actor, t.toOutletId)) throw notFound('Transfer');
    const outletRows = await this.db.select({ id: outlets.id, name: outlets.name, code: outlets.code }).from(outlets).where(inArray(outlets.id, [t.fromOutletId, t.toOutletId]));
    const lines = await this.db
      .select({
        id: stockTransferLines.id,
        itemId: stockTransferLines.itemId,
        itemName: items.name,
        sku: items.sku,
        baseUnit: items.baseUnit,
        quantitySent: stockTransferLines.quantitySent,
        quantityReceived: stockTransferLines.quantityReceived,
        quantityWrittenOff: stockTransferLines.quantityWrittenOff,
      })
      .from(stockTransferLines)
      .innerJoin(items, eq(items.id, stockTransferLines.itemId))
      .where(eq(stockTransferLines.transferId, id))
      .orderBy(items.name);
    const receipts = await this.db
      .select({ id: stockTransferReceipts.id, receivedAt: stockTransferReceipts.receivedAt, receivedBy: users.fullName, note: stockTransferReceipts.note })
      .from(stockTransferReceipts)
      .innerJoin(users, eq(users.id, stockTransferReceipts.receivedById))
      .where(eq(stockTransferReceipts.transferId, id))
      .orderBy(stockTransferReceipts.receivedAt);
    const receiptLines = receipts.length
      ? await this.db.select().from(stockTransferReceiptLines).where(inArray(stockTransferReceiptLines.receiptId, receipts.map((r) => r.id)))
      : [];
    return {
      ...t,
      fromOutlet: outletRows.find((o) => o.id === t.fromOutletId),
      toOutlet: outletRows.find((o) => o.id === t.toOutletId),
      lines: lines.map((l) => ({ ...l, outstanding: l.quantitySent - l.quantityReceived - l.quantityWrittenOff })),
      receipts: receipts.map((r) => ({ ...r, lines: receiptLines.filter((rl) => rl.receiptId === r.id).map((rl) => ({ lineId: rl.transferLineId, quantity: rl.quantity })) })),
    };
  }
}
