import { Inject, Injectable } from '@nestjs/common';
import { aliasedTable, and, asc, desc, eq, gte, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config';
import { DB, type Database } from '../../db/client';
import { customOrders, customers, outlets, payments, sales, users } from '../../db/schema';
import { Actor, assertOutletAccess, assertOwner, canAccessOutlet, isOwner, outletScope } from '../../common/actor';
import { audit, notifyOwners } from '../../common/audit';
import { businessDate } from '../../common/business-time';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { documentNumber } from '../../common/sequence';
import { getOutletOrThrow } from '../inventory/inventory.service';
import type { TenderInput } from '../sales/pricing';

type OrderStatus = (typeof customOrders.$inferSelect)['status'];

export interface CustomerInput {
  fullName: string;
  phone: string;
  email?: string;
  address?: string;
  notes?: string;
}

const paidExpr = sql<number>`coalesce((select sum(p.amount) from payments p where p.custom_order_id = ${customOrders.id}), 0)::int`;

@Injectable()
export class CustomersService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /* ---------------- customers */

  list(f: { q?: string; limit: number; offset: number }) {
    const where = f.q ? or(ilike(customers.fullName, `%${f.q}%`), ilike(customers.phone, `%${f.q}%`)) : undefined;
    return this.db
      .select({
        id: customers.id,
        fullName: customers.fullName,
        phone: customers.phone,
        email: customers.email,
        address: customers.address,
        notes: customers.notes,
        createdAt: customers.createdAt,
        totalSpent: sql<number>`coalesce((select sum(s.grand_total) from sales s where s.customer_id = ${customers.id} and s.status = 'COMPLETED'), 0)::int`,
        visits: sql<number>`(select count(*) from sales s where s.customer_id = ${customers.id} and s.status = 'COMPLETED')::int`,
      })
      .from(customers)
      .where(where)
      .orderBy(asc(customers.fullName))
      .limit(f.limit)
      .offset(f.offset);
  }

  async get(actor: Actor, id: string) {
    const [c] = await this.db.select().from(customers).where(eq(customers.id, id));
    if (!c) throw notFound('Customer');
    const scope = actor.outletIds;
    const recentSales = await this.db
      .select({ id: sales.id, billNo: sales.billNo, grandTotal: sales.grandTotal, status: sales.status, createdAt: sales.createdAt })
      .from(sales)
      .where(scope ? and(eq(sales.customerId, id), inArray(sales.outletId, scope)) : eq(sales.customerId, id))
      .orderBy(desc(sales.createdAt))
      .limit(20);
    const orders = await this.db
      .select({ id: customOrders.id, orderNo: customOrders.orderNo, title: customOrders.title, status: customOrders.status, dueAt: customOrders.dueAt, totalAmount: customOrders.totalAmount })
      .from(customOrders)
      .where(eq(customOrders.customerId, id))
      .orderBy(desc(customOrders.dueAt))
      .limit(20);
    return { ...c, recentSales, orders };
  }

  async create(actor: Actor, input: CustomerInput) {
    return this.db.transaction(async (tx) => {
      const [c] = await tx.insert(customers).values({ ...input, createdById: actor.userId }).returning();
      await audit(tx, actor, { action: 'CUSTOMER_CREATED', entityType: 'customer', entityId: c.id, after: c });
      return c;
    });
  }

  async update(actor: Actor, id: string, input: Partial<CustomerInput>) {
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(customers).where(eq(customers.id, id));
      if (!before) throw notFound('Customer');
      const [after] = await tx.update(customers).set({ ...input, updatedAt: new Date() }).where(eq(customers.id, id)).returning();
      await audit(tx, actor, { action: 'CUSTOMER_UPDATED', entityType: 'customer', entityId: id, before, after });
      return after;
    });
  }

  /* ---------------- custom cake orders */

  async createOrder(
    actor: Actor,
    input: { outletId: string; pickupOutletId: string; customerId: string; title: string; specifications: Record<string, unknown>; dueAt: Date; totalAmount: number; advance?: TenderInput },
  ) {
    assertOutletAccess(actor, input.outletId);
    const outlet = await getOutletOrThrow(this.db, input.outletId);
    await getOutletOrThrow(this.db, input.pickupOutletId);
    if (input.dueAt.getTime() < Date.now() + 30 * 60_000) throw badRequest('The due time must be at least 30 minutes from now.');
    if (input.advance && input.advance.amount > input.totalAmount) throw badRequest('The advance cannot be more than the order total.');
    const [customer] = await this.db.select().from(customers).where(eq(customers.id, input.customerId));
    if (!customer) throw notFound('Customer');

    const id = await this.db.transaction(async (tx) => {
      const orderNo = await documentNumber(tx, 'CO', outlet.code, businessDate(this.config.businessTimezone).slice(0, 4));
      const [o] = await tx
        .insert(customOrders)
        .values({
          orderNo,
          outletId: input.outletId,
          pickupOutletId: input.pickupOutletId,
          customerId: input.customerId,
          title: input.title,
          specifications: input.specifications,
          dueAt: input.dueAt,
          totalAmount: input.totalAmount,
          createdById: actor.userId,
        })
        .returning();
      if (input.advance) {
        await tx.insert(payments).values({ outletId: input.outletId, customOrderId: o.id, method: input.advance.method, amount: input.advance.amount, reference: input.advance.reference ?? 'Advance', receivedById: actor.userId });
      }
      await audit(tx, actor, { action: 'ORDER_CREATED', entityType: 'custom_order', entityId: o.id, outletId: input.outletId, after: { orderNo, totalAmount: input.totalAmount, advance: input.advance?.amount ?? 0, dueAt: input.dueAt } });
      await notifyOwners(tx, 'INFO', 'New cake order', `${orderNo}: ${input.title} for ${customer.fullName}, due ${input.dueAt.toISOString()}.`);
      return o.id;
    });
    return this.getOrder(actor, id);
  }

  async listOrders(actor: Actor, f: { outletId?: string; status?: OrderStatus[]; dueFrom?: Date; dueTo?: Date; q?: string; limit: number; offset: number }) {
    const scope = outletScope(actor, f.outletId);
    const pickup = aliasedTable(outlets, 'pickup_o');
    const conds: SQL[] = [];
    if (scope) conds.push(or(inArray(customOrders.outletId, scope), inArray(customOrders.pickupOutletId, scope))!);
    if (f.status?.length) conds.push(inArray(customOrders.status, f.status));
    if (f.dueFrom) conds.push(gte(customOrders.dueAt, f.dueFrom));
    if (f.dueTo) conds.push(lt(customOrders.dueAt, f.dueTo));
    if (f.q) conds.push(or(ilike(customOrders.orderNo, `%${f.q}%`), ilike(customers.fullName, `%${f.q}%`), ilike(customers.phone, `%${f.q}%`))!);
    const rows = await this.db
      .select({
        id: customOrders.id,
        orderNo: customOrders.orderNo,
        title: customOrders.title,
        status: customOrders.status,
        dueAt: customOrders.dueAt,
        totalAmount: customOrders.totalAmount,
        paidAmount: paidExpr,
        outletId: customOrders.outletId,
        pickupOutletId: customOrders.pickupOutletId,
        pickupOutletName: pickup.name,
        customerId: customers.id,
        customerName: customers.fullName,
        customerPhone: customers.phone,
        createdAt: customOrders.createdAt,
      })
      .from(customOrders)
      .innerJoin(customers, eq(customers.id, customOrders.customerId))
      .innerJoin(pickup, eq(pickup.id, customOrders.pickupOutletId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(customOrders.dueAt))
      .limit(f.limit)
      .offset(f.offset);
    return rows.map((r) => ({ ...r, balanceDue: r.totalAmount - r.paidAmount }));
  }

  async getOrder(actor: Actor, id: string) {
    const [row] = await this.db
      .select({ order: customOrders, paidAmount: paidExpr, customer: { id: customers.id, fullName: customers.fullName, phone: customers.phone }, createdBy: users.fullName })
      .from(customOrders)
      .innerJoin(customers, eq(customers.id, customOrders.customerId))
      .innerJoin(users, eq(users.id, customOrders.createdById))
      .where(eq(customOrders.id, id));
    if (!row || (!canAccessOutlet(actor, row.order.outletId) && !canAccessOutlet(actor, row.order.pickupOutletId))) throw notFound('Order');
    const pays = await this.db
      .select({ id: payments.id, outletId: payments.outletId, method: payments.method, amount: payments.amount, reference: payments.reference, createdAt: payments.createdAt })
      .from(payments)
      .where(eq(payments.customOrderId, id))
      .orderBy(payments.createdAt);
    return { ...row.order, paidAmount: row.paidAmount, balanceDue: row.order.totalAmount - row.paidAmount, customer: row.customer, createdBy: row.createdBy, payments: pays };
  }

  private async lockOrder(tx: Database, id: string) {
    const [o] = await tx.select().from(customOrders).where(eq(customOrders.id, id)).for('update');
    if (!o) throw notFound('Order');
    const [{ paid }] = await tx.select({ paid: sql<number>`coalesce(sum(${payments.amount}), 0)::int` }).from(payments).where(eq(payments.customOrderId, id));
    return { ...o, paid };
  }

  /** Owner moves the order through production. */
  async setStatus(actor: Actor, id: string, status: 'IN_PRODUCTION' | 'READY') {
    assertOwner(actor);
    const allowed: Record<string, OrderStatus[]> = { IN_PRODUCTION: ['PLACED'], READY: ['PLACED', 'IN_PRODUCTION'] };
    await this.db.transaction(async (tx) => {
      const o = await this.lockOrder(tx, id);
      if (!allowed[status].includes(o.status)) throw conflict('INVALID_STATE', `Cannot change a ${o.status} order to ${status}.`);
      await tx.update(customOrders).set({ status, updatedAt: new Date() }).where(eq(customOrders.id, id));
      await audit(tx, actor, { action: 'ORDER_STATUS_CHANGED', entityType: 'custom_order', entityId: id, outletId: o.outletId, before: { status: o.status }, after: { status } });
    });
    return this.getOrder(actor, id);
  }

  async addPayment(actor: Actor, id: string, input: { outletId: string } & TenderInput) {
    assertOutletAccess(actor, input.outletId);
    await this.db.transaction(async (tx) => {
      const o = await this.lockOrder(tx, id);
      if (input.outletId !== o.outletId && input.outletId !== o.pickupOutletId) throw forbidden('Payments are taken at the ordering or pickup outlet.', 'OUTLET_FORBIDDEN');
      if (o.status === 'CANCELLED' || o.status === 'DELIVERED') throw conflict('INVALID_STATE', `This order is ${o.status.toLowerCase()}.`);
      if (input.amount > o.totalAmount - o.paid) throw badRequest(`Only ${o.totalAmount - o.paid} is due on this order.`);
      await tx.insert(payments).values({ outletId: input.outletId, customOrderId: id, method: input.method, amount: input.amount, reference: input.reference ?? null, receivedById: actor.userId });
      await audit(tx, actor, { action: 'ORDER_PAYMENT', entityType: 'custom_order', entityId: id, outletId: input.outletId, after: { method: input.method, amount: input.amount } });
    });
    return this.getOrder(actor, id);
  }

  /** Hand-over to the customer at the pickup outlet; the order must be READY and fully paid. */
  async deliver(actor: Actor, id: string) {
    await this.db.transaction(async (tx) => {
      const o = await this.lockOrder(tx, id);
      if (!canAccessOutlet(actor, o.pickupOutletId)) throw forbidden('Orders are delivered at the pickup outlet.', 'OUTLET_FORBIDDEN');
      if (o.status !== 'READY') throw conflict('INVALID_STATE', 'Only orders marked READY can be delivered.');
      if (o.paid < o.totalAmount) throw conflict('BALANCE_DUE', `Collect the remaining ${o.totalAmount - o.paid} before delivery.`, { balanceDue: o.totalAmount - o.paid });
      await tx.update(customOrders).set({ status: 'DELIVERED', deliveredAt: new Date(), updatedAt: new Date() }).where(eq(customOrders.id, id));
      await audit(tx, actor, { action: 'ORDER_DELIVERED', entityType: 'custom_order', entityId: id, outletId: o.pickupOutletId });
    });
    return this.getOrder(actor, id);
  }

  /** Owner only. Optional refund (up to the amount paid) is recorded as a negative payment. */
  async cancelOrder(actor: Actor, id: string, input: { reason: string; refund?: TenderInput }) {
    assertOwner(actor);
    await this.db.transaction(async (tx) => {
      const o = await this.lockOrder(tx, id);
      if (o.status === 'CANCELLED' || o.status === 'DELIVERED') throw conflict('INVALID_STATE', `This order is already ${o.status.toLowerCase()}.`);
      if (input.refund && input.refund.amount > o.paid) throw badRequest(`Refund cannot exceed the ${o.paid} paid.`);
      if (input.refund) {
        await tx.insert(payments).values({ outletId: o.outletId, customOrderId: id, method: input.refund.method, amount: -input.refund.amount, reference: input.refund.reference ?? `REFUND ${o.orderNo}`, receivedById: actor.userId });
      }
      await tx.update(customOrders).set({ status: 'CANCELLED', cancelledAt: new Date(), cancelReason: input.reason, updatedAt: new Date() }).where(eq(customOrders.id, id));
      await audit(tx, actor, { action: 'ORDER_CANCELLED', entityType: 'custom_order', entityId: id, outletId: o.outletId, before: { status: o.status, paid: o.paid }, after: { reason: input.reason, refund: input.refund?.amount ?? 0 } });
    });
    return this.getOrder(actor, id);
  }

  /** Used by isOwner checks in controllers that need a quick yes/no. */
  static canManage(actor: Actor) {
    return isOwner(actor);
  }
}
