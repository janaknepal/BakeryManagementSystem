import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config';
import { DB, type Database } from '../../db/client';
import { items, outlets, purchaseLines, purchases, stockAdjustments, stockBalances, stockMovements, users } from '../../db/schema';
import { Actor, assertOutletAccess, assertOwner, isOwner, outletScope } from '../../common/actor';
import { audit, notifyOwners } from '../../common/audit';
import { businessDate } from '../../common/business-time';
import { badRequest, forbidden, notFound } from '../../common/errors';
import { documentNumber } from '../../common/sequence';
import { applyStockMovements, findLedgerMismatches } from './stock-ledger';

export type AdjustmentReason = 'OPENING_BALANCE' | 'COUNT_CORRECTION' | 'DAMAGED' | 'EXPIRED' | 'THEFT_LOSS' | 'SAMPLE' | 'OTHER';

const rowsOf = <T>(res: unknown) => (res as { rows: T[] }).rows;

export async function getOutletOrThrow(db: Database, outletId: string) {
  const [o] = await db.select().from(outlets).where(eq(outlets.id, outletId));
  if (!o) throw notFound('Outlet');
  if (!o.isActive) throw badRequest(`${o.name} is not active.`);
  return o;
}

@Injectable()
export class InventoryService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Stock on hand per outlet and item (every active item, zero if never stocked).
   * status: OUT (0), LOW (ingredient at/below reorder level), OK.
   */
  async balances(actor: Actor, f: { outletId?: string; itemType?: 'PRODUCT' | 'INGREDIENT'; q?: string; lowOnly: boolean }) {
    const scope = outletScope(actor, f.outletId);
    // Cashiers do not see raw materials (they belong to production at the main outlet).
    const itemType = isOwner(actor) ? f.itemType : 'PRODUCT';
    const res = await this.db.execute(sql`
      select * from (
        select o.id as "outletId", o.code as "outletCode", o.name as "outletName",
               i.id as "itemId", i.sku, i.name, i.type as "itemType", i.base_unit as "baseUnit",
               coalesce(b.quantity, 0)::int as quantity,
               ing.reorder_level as "reorderLevel",
               p.selling_price as "sellingPrice",
               case when coalesce(b.quantity, 0) = 0 then 'OUT'
                    when ing.reorder_level is not null and b.quantity <= ing.reorder_level then 'LOW'
                    else 'OK' end as status,
               b.updated_at as "updatedAt"
        from outlets o
        cross join items i
        left join stock_balances b on b.outlet_id = o.id and b.item_id = i.id
        left join ingredients ing on ing.item_id = i.id
        left join products p on p.item_id = i.id
        where o.is_active and i.is_active
          ${scope ? sql`and o.id in ${scope}` : sql``}
          ${itemType ? sql`and i.type = ${itemType}` : sql``}
          ${f.q ? sql`and (i.name ilike ${'%' + f.q + '%'} or i.sku ilike ${'%' + f.q + '%'})` : sql``}
      ) s
      ${f.lowOnly ? sql`where s.status <> 'OK'` : sql``}
      order by s."outletCode", s."itemType" desc, s.name`);
    return rowsOf<Record<string, unknown>>(res);
  }

  async movements(actor: Actor, f: { outletId?: string; itemId?: string; from?: Date; to?: Date; limit: number; offset: number }) {
    const scope = outletScope(actor, f.outletId);
    const conds: SQL[] = [];
    if (scope) conds.push(inArray(stockMovements.outletId, scope));
    if (f.itemId) conds.push(eq(stockMovements.itemId, f.itemId));
    if (f.from) conds.push(gte(stockMovements.createdAt, f.from));
    if (f.to) conds.push(lt(stockMovements.createdAt, f.to));
    if (!isOwner(actor)) conds.push(eq(items.type, 'PRODUCT'));
    return this.db
      .select({
        id: stockMovements.id,
        outletId: stockMovements.outletId,
        outletCode: outlets.code,
        itemId: stockMovements.itemId,
        itemName: items.name,
        baseUnit: items.baseUnit,
        movementType: stockMovements.movementType,
        quantityDelta: stockMovements.quantityDelta,
        balanceAfter: stockMovements.balanceAfter,
        referenceType: stockMovements.referenceType,
        referenceId: stockMovements.referenceId,
        note: stockMovements.note,
        createdBy: users.fullName,
        createdAt: stockMovements.createdAt,
      })
      .from(stockMovements)
      .innerJoin(items, eq(items.id, stockMovements.itemId))
      .innerJoin(outlets, eq(outlets.id, stockMovements.outletId))
      .innerJoin(users, eq(users.id, stockMovements.createdById))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(stockMovements.id))
      .limit(f.limit)
      .offset(f.offset);
  }

  /**
   * Manual adjustment with a mandatory reason. Owner: any direction and reason.
   * Cashier: only reductions (wastage, damage, expiry...) at their own outlet; increases
   * must come through transfers or an owner adjustment.
   */
  async adjust(actor: Actor, input: { outletId: string; itemId: string; quantityDelta: number; reason: AdjustmentReason; note?: string }) {
    assertOutletAccess(actor, input.outletId);
    if (!isOwner(actor)) {
      if (input.quantityDelta > 0) throw forbidden('Cashiers can only record stock reductions. Ask the owner to add stock.');
      if (input.reason === 'OPENING_BALANCE') throw forbidden('Only the owner can set opening balances.');
    }
    if (input.reason === 'OPENING_BALANCE' && input.quantityDelta < 0) throw badRequest('An opening balance must be positive.');
    if (['OTHER', 'THEFT_LOSS', 'COUNT_CORRECTION'].includes(input.reason) && !input.note) {
      throw badRequest('Please add a note explaining this adjustment.');
    }
    const outlet = await getOutletOrThrow(this.db, input.outletId);
    const [item] = await this.db.select().from(items).where(eq(items.id, input.itemId));
    if (!item) throw notFound('Item');
    if (!isOwner(actor) && item.type !== 'PRODUCT') throw forbidden();

    return this.db.transaction(async (tx) => {
      const [adj] = await tx
        .insert(stockAdjustments)
        .values({ ...input, note: input.note ?? null, createdById: actor.userId })
        .returning();
      const [applied] = await applyStockMovements(tx, actor.userId, [
        { outletId: input.outletId, itemId: input.itemId, delta: input.quantityDelta, type: 'ADJUSTMENT', referenceType: 'stock_adjustment', referenceId: adj.id, note: `${input.reason}${input.note ? ': ' + input.note : ''}` },
      ]);
      await audit(tx, actor, { action: 'STOCK_ADJUSTED', entityType: 'stock_adjustment', entityId: adj.id, outletId: input.outletId, after: { ...input, balanceAfter: applied.balanceAfter } });
      if (!isOwner(actor)) {
        await notifyOwners(tx, 'INFO', 'Stock adjusted', `${actor.fullName} recorded ${input.quantityDelta} ${item.baseUnit} of ${item.name} at ${outlet.name} (${input.reason}).`);
      }
      return { ...adj, balanceAfter: applied.balanceAfter };
    });
  }

  /** Physical count: records the difference between counted and system quantity as a COUNT_CORRECTION. */
  async count(actor: Actor, input: { outletId: string; itemId: string; countedQuantity: number; note?: string }) {
    assertOutletAccess(actor, input.outletId);
    const outlet = await getOutletOrThrow(this.db, input.outletId);
    const [item] = await this.db.select().from(items).where(eq(items.id, input.itemId));
    if (!item) throw notFound('Item');
    if (!isOwner(actor) && item.type !== 'PRODUCT') throw forbidden();

    return this.db.transaction(async (tx) => {
      // Lock (or create) the balance row so no sale slips in between reading and correcting.
      await tx.insert(stockBalances).values({ outletId: input.outletId, itemId: input.itemId, quantity: 0 }).onConflictDoNothing();
      const [bal] = await tx
        .select({ quantity: stockBalances.quantity })
        .from(stockBalances)
        .where(and(eq(stockBalances.outletId, input.outletId), eq(stockBalances.itemId, input.itemId)))
        .for('update');
      const delta = input.countedQuantity - bal.quantity;
      if (delta === 0) return { systemQuantity: bal.quantity, countedQuantity: input.countedQuantity, variance: 0, adjustmentId: null };
      const note = input.note ?? 'Physical count';
      const [adj] = await tx
        .insert(stockAdjustments)
        .values({ outletId: input.outletId, itemId: input.itemId, quantityDelta: delta, reason: 'COUNT_CORRECTION', note, createdById: actor.userId })
        .returning();
      await applyStockMovements(tx, actor.userId, [
        { outletId: input.outletId, itemId: input.itemId, delta, type: 'ADJUSTMENT', referenceType: 'stock_adjustment', referenceId: adj.id, note: `COUNT_CORRECTION: ${note}` },
      ]);
      await audit(tx, actor, { action: 'STOCK_COUNTED', entityType: 'stock_adjustment', entityId: adj.id, outletId: input.outletId, after: { systemQuantity: bal.quantity, countedQuantity: input.countedQuantity } });
      if (!isOwner(actor)) {
        await notifyOwners(tx, 'WARNING', 'Stock count variance', `${outlet.name}: ${item.name} counted ${input.countedQuantity}, system had ${bal.quantity} (${delta > 0 ? '+' : ''}${delta}).`);
      }
      return { systemQuantity: bal.quantity, countedQuantity: input.countedQuantity, variance: delta, adjustmentId: adj.id };
    });
  }

  async adjustments(actor: Actor, f: { outletId?: string; from?: Date; to?: Date; limit: number; offset: number }) {
    const scope = outletScope(actor, f.outletId);
    const conds: SQL[] = [];
    if (scope) conds.push(inArray(stockAdjustments.outletId, scope));
    if (f.from) conds.push(gte(stockAdjustments.createdAt, f.from));
    if (f.to) conds.push(lt(stockAdjustments.createdAt, f.to));
    return this.db
      .select({
        id: stockAdjustments.id,
        outletId: stockAdjustments.outletId,
        outletCode: outlets.code,
        itemId: stockAdjustments.itemId,
        itemName: items.name,
        baseUnit: items.baseUnit,
        quantityDelta: stockAdjustments.quantityDelta,
        reason: stockAdjustments.reason,
        note: stockAdjustments.note,
        createdBy: users.fullName,
        createdAt: stockAdjustments.createdAt,
      })
      .from(stockAdjustments)
      .innerJoin(items, eq(items.id, stockAdjustments.itemId))
      .innerJoin(outlets, eq(outlets.id, stockAdjustments.outletId))
      .innerJoin(users, eq(users.id, stockAdjustments.createdById))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(stockAdjustments.createdAt))
      .limit(f.limit)
      .offset(f.offset);
  }

  /** Owner: every balance must equal its ledger total; also lists goods still in transit. */
  async reconciliation(actor: Actor) {
    assertOwner(actor);
    const mismatches = await findLedgerMismatches(this.db);
    const transit = rowsOf(
      await this.db.execute(sql`
        select t.transfer_no as "transferNo", t.status, i.name as "itemName",
               (l.quantity_sent - l.quantity_received - l.quantity_written_off)::int as "inTransit"
        from stock_transfer_lines l
        join stock_transfers t on t.id = l.transfer_id
        join items i on i.id = l.item_id
        where t.status in ('DISPATCHED','PARTIALLY_RECEIVED')
          and l.quantity_sent > l.quantity_received + l.quantity_written_off
        order by t.transfer_no`),
    );
    return { consistent: mismatches.length === 0, mismatches, inTransit: transit, checkedAt: new Date() };
  }

  /* ---------------- purchases (goods received from suppliers) */

  async createPurchase(
    actor: Actor,
    input: { outletId: string; supplierName: string; invoiceRef?: string; notes?: string; lines: { itemId: string; quantity: number; lineCost: number }[] },
  ) {
    assertOwner(actor);
    const outlet = await getOutletOrThrow(this.db, input.outletId);
    const ids = input.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw badRequest('Each item may appear only once per purchase.');
    const found = await this.db.select({ id: items.id }).from(items).where(and(inArray(items.id, ids), eq(items.isActive, true)));
    if (found.length !== ids.length) throw badRequest('One or more items do not exist or are inactive.');

    return this.db.transaction(async (tx) => {
      const purchaseNo = await documentNumber(tx, 'P', outlet.code, businessDate(this.config.businessTimezone).slice(0, 4));
      const totalCost = input.lines.reduce((s, l) => s + l.lineCost, 0);
      const [p] = await tx
        .insert(purchases)
        .values({ purchaseNo, outletId: input.outletId, supplierName: input.supplierName, invoiceRef: input.invoiceRef ?? null, notes: input.notes ?? null, totalCost, createdById: actor.userId })
        .returning();
      await tx.insert(purchaseLines).values(input.lines.map((l) => ({ purchaseId: p.id, ...l })));
      await applyStockMovements(
        tx,
        actor.userId,
        input.lines.map((l) => ({ outletId: input.outletId, itemId: l.itemId, delta: l.quantity, type: 'PURCHASE' as const, referenceType: 'purchase', referenceId: p.id })),
      );
      await audit(tx, actor, { action: 'PURCHASE_RECORDED', entityType: 'purchase', entityId: p.id, outletId: input.outletId, after: { purchaseNo, totalCost, lines: input.lines } });
      return { ...p, lines: input.lines };
    });
  }

  async listPurchases(actor: Actor, f: { outletId?: string; from?: Date; to?: Date; limit: number; offset: number }) {
    assertOwner(actor);
    const conds: SQL[] = [];
    if (f.outletId) conds.push(eq(purchases.outletId, f.outletId));
    if (f.from) conds.push(gte(purchases.createdAt, f.from));
    if (f.to) conds.push(lt(purchases.createdAt, f.to));
    return this.db
      .select()
      .from(purchases)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(purchases.createdAt))
      .limit(f.limit)
      .offset(f.offset);
  }
}
