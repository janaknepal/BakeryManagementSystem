import type { PaymentMethodValue } from '../../common/payment-methods';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, ilike, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config';
import { DB, type Database } from '../../db/client';
import { customers, items, outlets, payments, products, saleItems, sales, users } from '../../db/schema';
import { Actor, assertOutletAccess, assertOwner, canAccessOutlet, isOwner, outletScope } from '../../common/actor';
import { audit } from '../../common/audit';
import { businessDate } from '../../common/business-time';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { documentNumber } from '../../common/sequence';
import { getOutletOrThrow } from '../inventory/inventory.service';
import { applyStockMovements } from '../inventory/stock-ledger';
import { allocatePayments, computeBill, type TenderInput } from './pricing';

export interface CreateSaleInput {
  outletId: string;
  customerId?: string;
  clientRef?: string;
  items: { productItemId: string; quantity: number; discountAmount: number }[];
  payments: TenderInput[];
}

@Injectable()
export class SalesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Completes a sale atomically: bill number, sale + lines + payments, and stock deduction
   * at the selling outlet. Prices and tax come from the database, never from the client.
   * If any line is short of stock, nothing is saved.
   */
  async create(actor: Actor, input: CreateSaleInput) {
    assertOutletAccess(actor, input.outletId);
    if (input.clientRef) {
      const existing = await this.findByClientRef(input.outletId, input.clientRef);
      if (existing) return { ...(await this.get(actor, existing)), replayed: true, changeDue: 0 };
    }
    const outlet = await getOutletOrThrow(this.db, input.outletId);
    const ids = input.items.map((i) => i.productItemId);
    if (new Set(ids).size !== ids.length) throw badRequest('Each product may appear only once per bill; change the quantity instead.');

    const catalog = await this.db
      .select({ id: items.id, name: items.name, isActive: items.isActive, price: products.sellingPrice, taxRateBp: products.taxRateBp })
      .from(products)
      .innerJoin(items, eq(items.id, products.itemId))
      .where(inArray(products.itemId, ids));
    const byId = new Map(catalog.map((p) => [p.id, p]));
    for (const line of input.items) {
      const p = byId.get(line.productItemId);
      if (!p || !p.isActive) throw badRequest('One or more products are not available for sale.');
    }
    const bill = computeBill(
      input.items.map((l) => ({ quantity: l.quantity, unitPrice: byId.get(l.productItemId)!.price, discountAmount: l.discountAmount, taxRateBp: byId.get(l.productItemId)!.taxRateBp })),
    );
    if (!isOwner(actor) && bill.discountTotal * 100 > bill.subtotal * this.config.cashierMaxDiscountPercent) {
      throw forbidden(`Discounts above ${this.config.cashierMaxDiscountPercent}% need the owner.`, 'DISCOUNT_LIMIT');
    }
    const { applied, changeDue } = allocatePayments(bill.grandTotal, input.payments);
    if (input.customerId) {
      const [c] = await this.db.select({ id: customers.id }).from(customers).where(eq(customers.id, input.customerId));
      if (!c) throw notFound('Customer');
    }

    let saleId: string;
    try {
      saleId = await this.db.transaction(async (tx) => {
        const billNo = await documentNumber(tx, 'B', outlet.code, businessDate(this.config.businessTimezone).slice(0, 4));
        const [sale] = await tx
          .insert(sales)
          .values({
            billNo,
            outletId: outlet.id,
            customerId: input.customerId ?? null,
            subtotal: bill.subtotal,
            discountTotal: bill.discountTotal,
            taxTotal: bill.taxTotal,
            grandTotal: bill.grandTotal,
            clientRef: input.clientRef ?? null,
            createdById: actor.userId,
          })
          .returning();
        await tx.insert(saleItems).values(
          input.items.map((l, i) => ({
            saleId: sale.id,
            productItemId: l.productItemId,
            quantity: l.quantity,
            unitPrice: bill.lines[i].unitPrice,
            discountAmount: bill.lines[i].discountAmount,
            taxRateBp: bill.lines[i].taxRateBp,
            taxAmount: bill.lines[i].taxAmount,
            lineTotal: bill.lines[i].lineTotal,
          })),
        );
        if (applied.length) {
          await tx.insert(payments).values(
            applied.map((p) => ({ outletId: outlet.id, saleId: sale.id, method: p.method, amount: p.amount, reference: p.reference ?? null, receivedById: actor.userId })),
          );
        }
        await applyStockMovements(
          tx,
          actor.userId,
          input.items.map((l) => ({ outletId: outlet.id, itemId: l.productItemId, delta: -l.quantity, type: 'SALE' as const, referenceType: 'sale', referenceId: sale.id, note: billNo })),
        );
        await audit(tx, actor, { action: 'SALE_COMPLETED', entityType: 'sale', entityId: sale.id, outletId: outlet.id, after: { billNo, grandTotal: bill.grandTotal, items: input.items.length } });
        return sale.id;
      });
    } catch (err) {
      // Two identical retries racing: the loser hits the (outlet, client_ref) unique key.
      if (input.clientRef && JSON.stringify(err, Object.getOwnPropertyNames(err as object)).includes('sales_client_ref_uq')) {
        const existing = await this.findByClientRef(input.outletId, input.clientRef);
        if (existing) return { ...(await this.get(actor, existing)), replayed: true, changeDue: 0 };
      }
      throw err;
    }
    return { ...(await this.get(actor, saleId)), replayed: false, changeDue };
  }

  private async findByClientRef(outletId: string, clientRef: string) {
    const [s] = await this.db.select({ id: sales.id }).from(sales).where(and(eq(sales.outletId, outletId), eq(sales.clientRef, clientRef)));
    return s?.id;
  }

  /** Owner only. Reverses stock and refunds every payment; the sale stays on record as VOIDED. */
  async void(actor: Actor, id: string, reason: string) {
    assertOwner(actor);
    await this.db.transaction(async (tx) => {
      const [sale] = await tx.select().from(sales).where(eq(sales.id, id)).for('update');
      if (!sale) throw notFound('Sale');
      if (sale.status !== 'COMPLETED') throw conflict('INVALID_STATE', 'This sale is already voided.');
      const lines = await tx.select().from(saleItems).where(eq(saleItems.saleId, id));
      const paid = await tx.select().from(payments).where(eq(payments.saleId, id));
      await tx.update(sales).set({ status: 'VOIDED', voidedById: actor.userId, voidedAt: new Date(), voidReason: reason }).where(eq(sales.id, id));
      await applyStockMovements(
        tx,
        actor.userId,
        lines.map((l) => ({ outletId: sale.outletId, itemId: l.productItemId, delta: l.quantity, type: 'SALE_VOID' as const, referenceType: 'sale', referenceId: sale.id, note: `Void ${sale.billNo}` })),
      );
      if (paid.length) {
        await tx.insert(payments).values(
          paid.map((p) => ({ outletId: sale.outletId, saleId: sale.id, method: p.method, amount: -p.amount, reference: `REFUND ${sale.billNo}`, receivedById: actor.userId })),
        );
      }
      await audit(tx, actor, { action: 'SALE_VOIDED', entityType: 'sale', entityId: id, outletId: sale.outletId, before: { status: 'COMPLETED' }, after: { status: 'VOIDED', reason } });
    });
    return this.get(actor, id);
  }

  async list(actor: Actor, f: { outletId?: string; from?: Date; to?: Date; status?: 'COMPLETED' | 'VOIDED'; method?: PaymentMethodValue; q?: string; limit: number; offset: number }) {
    const scope = outletScope(actor, f.outletId);
    const conds: SQL[] = [];
    if (scope) conds.push(inArray(sales.outletId, scope));
    if (f.from) conds.push(gte(sales.createdAt, f.from));
    if (f.to) conds.push(lt(sales.createdAt, f.to));
    if (f.status) conds.push(eq(sales.status, f.status));
    if (f.q) conds.push(ilike(sales.billNo, `%${f.q}%`));
    // Sales that received (at least part of) their payment by this method.
    if (f.method) conds.push(sql`exists (select 1 from ${payments} where ${payments.saleId} = ${sales.id} and ${payments.method} = ${f.method} and ${payments.amount} > 0)`);
    return this.db
      .select({
        id: sales.id,
        billNo: sales.billNo,
        outletId: sales.outletId,
        outletCode: outlets.code,
        status: sales.status,
        grandTotal: sales.grandTotal,
        discountTotal: sales.discountTotal,
        taxTotal: sales.taxTotal,
        customerName: customers.fullName,
        cashier: users.fullName,
        paymentMethods: sql<string | null>`(select string_agg(distinct ${payments.method}::text, ',') from ${payments} where ${payments.saleId} = ${sales.id} and ${payments.amount} > 0)`,
        createdAt: sales.createdAt,
      })
      .from(sales)
      .innerJoin(outlets, eq(outlets.id, sales.outletId))
      .innerJoin(users, eq(users.id, sales.createdById))
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(sales.createdAt))
      .limit(f.limit)
      .offset(f.offset);
  }

  /** Full bill including what is needed to print a receipt. */
  async get(actor: Actor, id: string) {
    const [row] = await this.db
      .select({ sale: sales, outlet: outlets, cashier: users.fullName, customer: { id: customers.id, fullName: customers.fullName, phone: customers.phone } })
      .from(sales)
      .innerJoin(outlets, eq(outlets.id, sales.outletId))
      .innerJoin(users, eq(users.id, sales.createdById))
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .where(eq(sales.id, id));
    if (!row || !canAccessOutlet(actor, row.sale.outletId)) throw notFound('Sale');
    const lines = await this.db
      .select({
        productItemId: saleItems.productItemId,
        name: items.name,
        sku: items.sku,
        quantity: saleItems.quantity,
        unitPrice: saleItems.unitPrice,
        discountAmount: saleItems.discountAmount,
        taxRateBp: saleItems.taxRateBp,
        taxAmount: saleItems.taxAmount,
        lineTotal: saleItems.lineTotal,
      })
      .from(saleItems)
      .innerJoin(items, eq(items.id, saleItems.productItemId))
      .where(eq(saleItems.saleId, id));
    const pays = await this.db
      .select({ method: payments.method, amount: payments.amount, reference: payments.reference, createdAt: payments.createdAt })
      .from(payments)
      .where(eq(payments.saleId, id))
      .orderBy(payments.createdAt);
    return {
      ...row.sale,
      outlet: { id: row.outlet.id, code: row.outlet.code, name: row.outlet.name, address: row.outlet.address, phone: row.outlet.phone },
      cashier: row.cashier,
      customer: row.customer?.id ? row.customer : null,
      lines,
      payments: pays,
    };
  }
}
