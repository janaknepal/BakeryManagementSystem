import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config';
import { DB, type Database } from '../../db/client';
import { Actor, outletScope } from '../../common/actor';
import { addDays, businessDate, businessDayRange } from '../../common/business-time';
import { badRequest } from '../../common/errors';

const rowsOf = <T>(res: unknown) => (res as { rows: T[] }).rows;
const n = (v: unknown) => Number(v ?? 0);

interface OutletRow { id: string; code: string; name: string; type: string }

@Injectable()
export class ReportsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async q<T>(query: SQL): Promise<T[]> {
    return rowsOf<T>(await this.db.execute(query));
  }

  /**
   * Daily business report for one business day (business time zone).
   * Owner: every outlet plus consolidated totals (or one outlet with ?outletId).
   * Cashier: their own outlet only.
   * Amounts are integer minor units; quantities are base units.
   */
  async daily(actor: Actor, f: { date?: string; outletId?: string }) {
    const tz = this.config.businessTimezone;
    const today = businessDate(tz);
    const date = f.date ?? today;
    if (date > today) throw badRequest('The report date cannot be in the future.');
    const scope = outletScope(actor, f.outletId);
    const { start, end } = await businessDayRange(this.db, date, tz);
    const inScope = (col: SQL) => (scope ? sql`and ${col} in ${scope}` : sql``);

    const outletRows = await this.q<OutletRow>(sql`
      select id, code, name, type from outlets where is_active ${inScope(sql`id`)} order by code`);

    const salesRows = await this.q<Record<string, unknown>>(sql`
      select outlet_id as "outletId",
             count(*) filter (where status = 'COMPLETED')::int as "billCount",
             count(*) filter (where status = 'VOIDED')::int as "voidedCount",
             coalesce(sum(grand_total) filter (where status = 'VOIDED'), 0)::int as "voidedAmount",
             coalesce(sum(subtotal) filter (where status = 'COMPLETED'), 0)::int as "grossSales",
             coalesce(sum(discount_total) filter (where status = 'COMPLETED'), 0)::int as "discounts",
             coalesce(sum(tax_total) filter (where status = 'COMPLETED'), 0)::int as "tax",
             coalesce(sum(grand_total) filter (where status = 'COMPLETED'), 0)::int as "netSales"
      from sales where created_at >= ${start} and created_at < ${end} ${inScope(sql`outlet_id`)}
      group by outlet_id`);

    const paymentRows = await this.q<{ outletId: string; method: string; source: string; amount: number }>(sql`
      select outlet_id as "outletId", method,
             case when sale_id is not null then 'SALE' else 'ORDER' end as source,
             sum(amount)::int as amount
      from payments where created_at >= ${start} and created_at < ${end} ${inScope(sql`outlet_id`)}
      group by 1, 2, 3`);

    const productRows = await this.q<{ outletId: string; productItemId: string; name: string; quantity: number; revenue: number }>(sql`
      select s.outlet_id as "outletId", si.product_item_id as "productItemId", i.name,
             sum(si.quantity)::int as quantity, sum(si.line_total)::int as revenue
      from sale_items si
      join sales s on s.id = si.sale_id and s.status = 'COMPLETED'
      join items i on i.id = si.product_item_id
      where s.created_at >= ${start} and s.created_at < ${end} ${inScope(sql`s.outlet_id`)}
      group by 1, 2, 3 order by revenue desc`);

    const hourlyRows = await this.q<{ outletId: string; hour: number; netSales: number; bills: number }>(sql`
      select outlet_id as "outletId", extract(hour from created_at at time zone ${tz})::int as hour,
             sum(grand_total)::int as "netSales", count(*)::int as bills
      from sales where status = 'COMPLETED' and created_at >= ${start} and created_at < ${end} ${inScope(sql`outlet_id`)}
      group by 1, 2 order by 2`);

    const productionRows = await this.q<{ outletId: string; productItemId: string; name: string; batches: number; quantity: number }>(sql`
      select b.outlet_id as "outletId", b.product_item_id as "productItemId", i.name,
             count(*)::int as batches, sum(b.produced_quantity)::int as quantity
      from production_batches b join items i on i.id = b.product_item_id
      where b.produced_at >= ${start} and b.produced_at < ${end} ${inScope(sql`b.outlet_id`)}
      group by 1, 2, 3 order by quantity desc`);

    const consumptionRows = await this.q<{ outletId: string; itemId: string; name: string; baseUnit: string; quantity: number }>(sql`
      select b.outlet_id as "outletId", c.ingredient_item_id as "itemId", i.name, i.base_unit as "baseUnit", sum(c.quantity)::int as quantity
      from production_consumptions c
      join production_batches b on b.id = c.batch_id
      join items i on i.id = c.ingredient_item_id
      where b.produced_at >= ${start} and b.produced_at < ${end} ${inScope(sql`b.outlet_id`)}
      group by 1, 2, 3, 4 order by quantity desc`);

    const dispatchedRows = await this.q<{ outletId: string; transfers: number; quantity: number }>(sql`
      select t.from_outlet_id as "outletId", count(distinct t.id)::int as transfers, sum(l.quantity_sent)::int as quantity
      from stock_transfers t join stock_transfer_lines l on l.transfer_id = t.id
      where t.dispatched_at >= ${start} and t.dispatched_at < ${end} ${inScope(sql`t.from_outlet_id`)}
      group by 1`);

    const receivedRows = await this.q<{ outletId: string; receipts: number; quantity: number }>(sql`
      select t.to_outlet_id as "outletId", count(distinct r.id)::int as receipts, sum(rl.quantity)::int as quantity
      from stock_transfer_receipts r
      join stock_transfers t on t.id = r.transfer_id
      join stock_transfer_receipt_lines rl on rl.receipt_id = r.id
      where r.received_at >= ${start} and r.received_at < ${end} ${inScope(sql`t.to_outlet_id`)}
      group by 1`);

    const openTransfers = await this.q<{ id: string; transferNo: string; status: string; fromOutletId: string; toOutletId: string }>(sql`
      select id, transfer_no as "transferNo", status, from_outlet_id as "fromOutletId", to_outlet_id as "toOutletId"
      from stock_transfers
      where status in ('REQUESTED','DRAFT','DISPATCHED','PARTIALLY_RECEIVED')
        ${scope ? sql`and (from_outlet_id in ${scope} or to_outlet_id in ${scope})` : sql``}
      order by created_at`);

    const wastageRows = await this.q<{ outletId: string; reason: string; itemId: string; name: string; baseUnit: string; quantity: number; estimatedValue: number }>(sql`
      select a.outlet_id as "outletId", a.reason, a.item_id as "itemId", i.name, i.base_unit as "baseUnit",
             (-sum(a.quantity_delta))::int as quantity,
             (-sum(a.quantity_delta * coalesce(p.selling_price, 0)))::int as "estimatedValue"
      from stock_adjustments a
      join items i on i.id = a.item_id
      left join products p on p.item_id = a.item_id
      where a.quantity_delta < 0 and a.reason in ('DAMAGED','EXPIRED','THEFT_LOSS','SAMPLE','OTHER')
        and a.created_at >= ${start} and a.created_at < ${end} ${inScope(sql`a.outlet_id`)}
      group by 1, 2, 3, 4, 5 order by quantity desc`);

    const expenseRows = await this.q<{ outletId: string; category: string; amount: number; count: number }>(sql`
      select outlet_id as "outletId", category, sum(amount)::int as amount, count(*)::int as count
      from expenses where voided_at is null and expense_date = ${date}::date ${inScope(sql`outlet_id`)}
      group by 1, 2 order by amount desc`);

    const purchaseRows = await this.q<{ outletId: string; purchases: number; totalCost: number }>(sql`
      select outlet_id as "outletId", count(*)::int as purchases, sum(total_cost)::int as "totalCost"
      from purchases where created_at >= ${start} and created_at < ${end} ${inScope(sql`outlet_id`)}
      group by 1`);

    const ordersPlaced = await this.q<{ outletId: string; count: number; value: number }>(sql`
      select outlet_id as "outletId", count(*)::int as count, sum(total_amount)::int as value
      from custom_orders where created_at >= ${start} and created_at < ${end} ${inScope(sql`outlet_id`)}
      group by 1`);

    const { start: tomorrowStart, end: tomorrowEnd } = await businessDayRange(this.db, addDays(date, 1), tz);
    const ordersDue = await this.q<Record<string, unknown>>(sql`
      select o.id, o.order_no as "orderNo", o.title, o.status, o.due_at as "dueAt", o.pickup_outlet_id as "pickupOutletId",
             c.full_name as "customerName", o.total_amount as "totalAmount",
             coalesce((select sum(amount) from payments p where p.custom_order_id = o.id), 0)::int as "paidAmount"
      from custom_orders o join customers c on c.id = o.customer_id
      where o.status not in ('DELIVERED','CANCELLED') and o.due_at < ${tomorrowEnd}
        ${scope ? sql`and (o.outlet_id in ${scope} or o.pickup_outlet_id in ${scope})` : sql``}
      order by o.due_at`);

    const lowStock = await this.q<Record<string, unknown>>(sql`
      select o.id as "outletId", o.code as "outletCode", i.id as "itemId", i.name, i.type as "itemType", i.base_unit as "baseUnit",
             coalesce(b.quantity, 0)::int as quantity, ing.reorder_level as "reorderLevel",
             case when coalesce(b.quantity, 0) = 0 then 'OUT' else 'LOW' end as status
      from outlets o cross join items i
      left join stock_balances b on b.outlet_id = o.id and b.item_id = i.id
      left join ingredients ing on ing.item_id = i.id
      where o.is_active and i.is_active ${inScope(sql`o.id`)}
        and ((i.type = 'INGREDIENT' and o.type = 'MAIN' and coalesce(b.quantity, 0) <= coalesce(ing.reorder_level, 0))
          or (i.type = 'PRODUCT' and coalesce(b.quantity, 0) = 0))
        ${actor.role === 'OWNER' ? sql`` : sql`and i.type = 'PRODUCT'`}
      order by o.code, i.type desc, i.name`);

    const stockValue = await this.q<{ outletId: string; products: number; units: number; retailValue: number }>(sql`
      select b.outlet_id as "outletId", count(*) filter (where b.quantity > 0)::int as products,
             sum(b.quantity)::int as units, sum(b.quantity * p.selling_price)::int as "retailValue"
      from stock_balances b join products p on p.item_id = b.item_id
      where true ${inScope(sql`b.outlet_id`)}
      group by 1`);

    const outletsOut = outletRows.map((o) => {
      const s = salesRows.find((r) => r.outletId === o.id) ?? {};
      const pays = paymentRows.filter((p) => p.outletId === o.id);
      const exp = expenseRows.filter((e) => e.outletId === o.id);
      const waste = wastageRows.filter((w) => w.outletId === o.id);
      const expensesTotal = exp.reduce((t, e) => t + n(e.amount), 0);
      const netSales = n(s.netSales);
      return {
        outlet: o,
        sales: {
          billCount: n(s.billCount),
          voidedCount: n(s.voidedCount),
          voidedAmount: n(s.voidedAmount),
          grossSales: n(s.grossSales),
          discounts: n(s.discounts),
          tax: n(s.tax),
          netSales,
          averageBill: n(s.billCount) ? Math.round(netSales / n(s.billCount)) : 0,
        },
        payments: summarisePayments(pays),
        topProducts: productRows.filter((p) => p.outletId === o.id).slice(0, 10),
        hourly: hourlyRows.filter((h) => h.outletId === o.id).map(({ hour, netSales: v, bills }) => ({ hour, netSales: v, bills })),
        production: productionRows.filter((p) => p.outletId === o.id),
        ingredientsUsed: consumptionRows.filter((c) => c.outletId === o.id),
        transfers: {
          dispatched: dispatchedRows.find((d) => d.outletId === o.id) ?? { transfers: 0, quantity: 0 },
          received: receivedRows.find((r) => r.outletId === o.id) ?? { receipts: 0, quantity: 0 },
        },
        wastage: { lines: waste, estimatedValue: waste.reduce((t, w) => t + n(w.estimatedValue), 0) },
        expenses: { byCategory: exp, total: expensesTotal },
        purchases: purchaseRows.find((p) => p.outletId === o.id) ?? { purchases: 0, totalCost: 0 },
        customOrders: ordersPlaced.find((p) => p.outletId === o.id) ?? { count: 0, value: 0 },
        stock: stockValue.find((v) => v.outletId === o.id) ?? { products: 0, units: 0, retailValue: 0 },
        netAfterExpenses: netSales - expensesTotal,
      };
    });

    const sum = (pick: (o: (typeof outletsOut)[number]) => number) => outletsOut.reduce((t, o) => t + pick(o), 0);
    return {
      date,
      timezone: tz,
      generatedAt: new Date(),
      isFinal: date < today,
      scope: scope ? 'OUTLET' : 'ALL',
      consolidated: {
        billCount: sum((o) => o.sales.billCount),
        grossSales: sum((o) => o.sales.grossSales),
        discounts: sum((o) => o.sales.discounts),
        tax: sum((o) => o.sales.tax),
        netSales: sum((o) => o.sales.netSales),
        voidedCount: sum((o) => o.sales.voidedCount),
        expenses: sum((o) => o.expenses.total),
        purchases: sum((o) => n(o.purchases.totalCost)),
        wastageValue: sum((o) => o.wastage.estimatedValue),
        cashCollected: sum((o) => o.payments.byMethod.CASH ?? 0),
        totalCollected: sum((o) => o.payments.total),
        netAfterExpenses: sum((o) => o.netAfterExpenses),
        productionUnits: sum((o) => o.production.reduce((t, p) => t + n(p.quantity), 0)),
      },
      outlets: outletsOut,
      openTransfers,
      ordersDue,
      lowStock,
      tomorrow: { start: tomorrowStart, end: tomorrowEnd },
    };
  }

  /** Net sales per business day for the last `days` days, per outlet (for trend charts). */
  /**
   * Sales breakdown over a range of business days (inclusive): by product, cashier, outlet and
   * payment method. Completed sales only; voided bills are counted separately. Every grouping sums
   * to the same net sales figure, computed from the stored bill lines (never from client data).
   */
  async salesBreakdown(actor: Actor, f: { from?: string; to?: string; outletId?: string }) {
    const tz = this.config.businessTimezone;
    const today = businessDate(tz);
    const to = f.to ?? today;
    const from = f.from ?? to;
    if (from > to) throw badRequest('"From" must be on or before "to".');
    if (addDays(from, 92) <= to) throw badRequest('Choose a range of at most 92 days.');
    const scope = outletScope(actor, f.outletId);
    const { start } = await businessDayRange(this.db, from, tz);
    const { end } = await businessDayRange(this.db, to, tz);
    const inScope = scope ? sql`and s.outlet_id in ${scope}` : sql``;
    const completed = sql`s.status = 'COMPLETED' and s.created_at >= ${start} and s.created_at < ${end} ${inScope}`;

    const byProduct = await this.q<{ productId: string; sku: string; name: string; quantity: number; bills: number; netSales: number }>(sql`
      select i.id as "productId", i.sku, i.name,
             sum(si.quantity)::int as quantity, count(distinct s.id)::int as bills, sum(si.line_total)::int as "netSales"
      from sale_items si join sales s on s.id = si.sale_id join items i on i.id = si.product_item_id
      where ${completed}
      group by i.id, i.sku, i.name order by "netSales" desc, i.name`);

    const byCashier = await this.q<{ userId: string; employeeId: string; fullName: string; role: string; bills: number; netSales: number; discounts: number }>(sql`
      select u.id as "userId", u.employee_id as "employeeId", u.full_name as "fullName", u.role,
             count(*)::int as bills, sum(s.grand_total)::int as "netSales", sum(s.discount_total)::int as discounts
      from sales s join users u on u.id = s.created_by_id
      where ${completed}
      group by u.id order by "netSales" desc`);

    const byOutlet = await this.q<{ outletId: string; code: string; name: string; bills: number; netSales: number; voidedCount: number }>(sql`
      select o.id as "outletId", o.code, o.name,
             count(*) filter (where s.status = 'COMPLETED')::int as bills,
             coalesce(sum(s.grand_total) filter (where s.status = 'COMPLETED'), 0)::int as "netSales",
             count(*) filter (where s.status = 'VOIDED')::int as "voidedCount"
      from sales s join outlets o on o.id = s.outlet_id
      where s.created_at >= ${start} and s.created_at < ${end} ${inScope}
      group by o.id order by o.code`);

    // Money actually kept for completed bills, by method (cash net of change; refunds of voided bills excluded).
    const byMethod = await this.q<{ method: string; amount: number; payments: number }>(sql`
      select p.method::text as method, sum(p.amount)::int as amount, count(*)::int as payments
      from payments p join sales s on s.id = p.sale_id
      where ${completed}
      group by p.method order by amount desc`);

    const netSales = byOutlet.reduce((t, o) => t + n(o.netSales), 0);
    return {
      from,
      to,
      timezone: tz,
      scope: scope ?? 'ALL',
      totals: { bills: byOutlet.reduce((t, o) => t + n(o.bills), 0), netSales, voidedCount: byOutlet.reduce((t, o) => t + n(o.voidedCount), 0) },
      byProduct: byProduct.map((r) => ({ ...r, quantity: n(r.quantity), bills: n(r.bills), netSales: n(r.netSales) })),
      byCashier: byCashier.map((r) => ({ ...r, bills: n(r.bills), netSales: n(r.netSales), discounts: n(r.discounts) })),
      byOutlet: byOutlet.map((r) => ({ ...r, bills: n(r.bills), netSales: n(r.netSales), voidedCount: n(r.voidedCount) })),
      byMethod: byMethod.map((r) => ({ ...r, amount: n(r.amount), payments: n(r.payments) })),
    };
  }

  async salesTrend(actor: Actor, f: { days: number; outletId?: string }) {
    const tz = this.config.businessTimezone;
    const scope = outletScope(actor, f.outletId);
    const to = businessDate(tz);
    const from = addDays(to, -(f.days - 1));
    const { start } = await businessDayRange(this.db, from, tz);
    const { end } = await businessDayRange(this.db, to, tz);
    const rows = await this.q<{ day: string; outletId: string; netSales: number; bills: number }>(sql`
      select to_char((created_at at time zone ${tz})::date, 'YYYY-MM-DD') as day, outlet_id as "outletId",
             sum(grand_total)::int as "netSales", count(*)::int as bills
      from sales where status = 'COMPLETED' and created_at >= ${start} and created_at < ${end}
        ${scope ? sql`and outlet_id in ${scope}` : sql``}
      group by 1, 2 order by 1`);
    const days: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
    return { from, to, days, rows };
  }
}

function summarisePayments(rows: { method: string; source: string; amount: number }[]) {
  const byMethod: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  for (const r of rows) {
    byMethod[r.method] = (byMethod[r.method] ?? 0) + n(r.amount);
    bySource[r.source] = (bySource[r.source] ?? 0) + n(r.amount);
  }
  return { byMethod, bySource, total: rows.reduce((t, r) => t + n(r.amount), 0) };
}
