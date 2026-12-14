import { eq } from 'drizzle-orm';
import { expenses } from '../../src/db/schema';
import { businessDate } from '../../src/common/business-time';
import { Harness } from '../helpers/harness';

describe('Customers, custom orders, expenses and daily reports', () => {
  let h: Harness;
  let owner: string;
  let cashier: string;
  let MAIN: string;
  let SO: string;
  let customerId: string;
  const inTwoDays = () => new Date(Date.now() + 2 * 86_400_000).toISOString();

  beforeAll(async () => {
    h = await Harness.start();
    owner = await h.ownerToken();
    cashier = await h.cashierToken();
    MAIN = h.seed.outlets.main;
    SO = h.seed.outlets.branch;
  });
  afterAll(() => h.stop());

  describe('customers', () => {
    it('cashier registers and finds a customer; phone is normalised and unique', async () => {
      const c = await h.api('POST', '/customers', { token: cashier, body: { fullName: 'Sita Sharma', phone: '+977 980-1234567' } });
      expect(c.status).toBe(201);
      expect(c.body.phone).toBe('+9779801234567');
      customerId = c.body.id;
      const dup = await h.api('POST', '/customers', { token: cashier, body: { fullName: 'Other', phone: '+9779801234567' } });
      expect(dup.status).toBe(409);
      const found = await h.api('GET', '/customers?q=sita', { token: cashier });
      expect(found.body[0].id).toBe(customerId);
      expect((await h.api('POST', '/customers', { token: cashier, body: { fullName: 'X', phone: 'abc' } })).status).toBe(400);
    });
  });

  describe('custom cake orders', () => {
    let orderId: string;

    it('cashier takes an order with an advance', async () => {
      const r = await h.api('POST', '/orders', {
        token: cashier,
        body: {
          outletId: SO,
          pickupOutletId: SO,
          customerId,
          title: 'Birthday cake',
          specifications: { flavor: 'Black forest', weightGrams: 1000, messageOnCake: 'Happy Birthday Asha' },
          dueAt: inTwoDays(),
          totalAmount: 150000,
          advance: { method: 'CASH', amount: 50000 },
        },
      });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ status: 'PLACED', paidAmount: 50000, balanceDue: 100000 });
      expect(r.body.orderNo).toMatch(/^CO-SO1-/);
      orderId = r.body.id;
    });

    it('rejects unknown specification fields, past due dates and advance > total', async () => {
      const base = { outletId: SO, pickupOutletId: SO, customerId, title: 'X', dueAt: inTwoDays(), totalAmount: 1000 };
      expect((await h.api('POST', '/orders', { token: cashier, body: { ...base, specifications: { hack: 1 } } })).status).toBe(400);
      expect((await h.api('POST', '/orders', { token: cashier, body: { ...base, dueAt: new Date(Date.now() - 1000).toISOString() } })).status).toBe(400);
      expect((await h.api('POST', '/orders', { token: cashier, body: { ...base, advance: { method: 'CASH', amount: 2000 } } })).status).toBe(400);
    });

    it('only the owner moves the order through production', async () => {
      expect((await h.api('POST', `/orders/${orderId}/status`, { token: cashier, body: { status: 'READY' } })).status).toBe(403);
      expect((await h.api('POST', `/orders/${orderId}/status`, { token: owner, body: { status: 'IN_PRODUCTION' } })).body.status).toBe('IN_PRODUCTION');
    });

    it('cannot deliver before READY or with a balance due', async () => {
      expect((await h.api('POST', `/orders/${orderId}/deliver`, { token: cashier })).status).toBe(409);
      await h.api('POST', `/orders/${orderId}/status`, { token: owner, body: { status: 'READY' } });
      const r = await h.api('POST', `/orders/${orderId}/deliver`, { token: cashier });
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('BALANCE_DUE');
    });

    it('collects the balance (no overpayment) and delivers', async () => {
      expect((await h.api('POST', `/orders/${orderId}/payments`, { token: cashier, body: { outletId: SO, method: 'CARD', amount: 100001, reference: 'APPR-1' } })).status).toBe(400);
      expect((await h.api('POST', `/orders/${orderId}/payments`, { token: cashier, body: { outletId: MAIN, method: 'CARD', amount: 100000, reference: 'APPR-2' } })).status).toBe(403);
      const p = await h.api('POST', `/orders/${orderId}/payments`, { token: cashier, body: { outletId: SO, method: 'CARD', amount: 100000, reference: 'APPR-3' } });
      expect(p.body.balanceDue).toBe(0);
      const d = await h.api('POST', `/orders/${orderId}/deliver`, { token: cashier });
      expect(d.body.status).toBe('DELIVERED');
    });

    it('owner cancels with a partial refund (never more than paid)', async () => {
      const o = await h.api('POST', '/orders', {
        token: owner,
        body: { outletId: MAIN, pickupOutletId: SO, customerId, title: 'Anniversary cake', dueAt: inTwoDays(), totalAmount: 90000, advance: { method: 'WALLET', amount: 30000, reference: 'WAL-100' } },
      });
      expect((await h.api('POST', `/orders/${o.body.id}/cancel`, { token: cashier, body: { reason: 'Customer called' } })).status).toBe(403);
      expect((await h.api('POST', `/orders/${o.body.id}/cancel`, { token: owner, body: { reason: 'x', refund: { method: 'WALLET', amount: 40000, reference: 'WAL-101' } } })).status).toBe(400);
      const c = await h.api('POST', `/orders/${o.body.id}/cancel`, { token: owner, body: { reason: 'Customer cancelled', refund: { method: 'WALLET', amount: 20000, reference: 'WAL-102' } } });
      expect(c.body).toMatchObject({ status: 'CANCELLED', paidAmount: 10000 });
    });

    it('cashier sees orders placed at or picked up from the branch', async () => {
      const list = await h.api('GET', '/orders', { token: cashier });
      expect(list.body.length).toBe(2);
      expect(list.body.every((o: { outletId: string; pickupOutletId: string }) => o.outletId === SO || o.pickupOutletId === SO)).toBe(true);
    });
  });

  describe('expenses', () => {
    it('records expenses per outlet; cashier only at the branch; no future dates', async () => {
      const a = await h.api('POST', '/expenses', { token: owner, body: { outletId: MAIN, category: 'UTILITIES', amount: 250000, description: 'Electricity bill' } });
      expect(a.status).toBe(201);
      const b = await h.api('POST', '/expenses', { token: cashier, body: { outletId: SO, category: 'TRANSPORT', amount: 15000, description: 'Delivery taxi' } });
      expect(b.status).toBe(201);
      expect((await h.api('POST', '/expenses', { token: cashier, body: { outletId: MAIN, category: 'OTHER', amount: 100, description: 'x' } })).status).toBe(403);
      expect((await h.api('POST', '/expenses', { token: owner, body: { outletId: MAIN, category: 'OTHER', amount: 100, description: 'x', expenseDate: '2999-01-01' } })).status).toBe(400);
      expect((await h.api('POST', '/expenses', { token: owner, body: { outletId: MAIN, category: 'OTHER', amount: 0, description: 'x' } })).status).toBe(400);
    });

    it('expenses are voided (owner), never deleted or edited', async () => {
      const e = await h.api('POST', '/expenses', { token: owner, body: { outletId: MAIN, category: 'OTHER', amount: 999, description: 'Typo entry' } });
      expect((await h.api('POST', `/expenses/${e.body.id}/void`, { token: cashier, body: { reason: 'typo' } })).status).toBe(403);
      expect((await h.api('POST', `/expenses/${e.body.id}/void`, { token: owner, body: { reason: 'Entered twice' } })).status).toBe(200);
      await expect(h.db.delete(expenses).where(eq(expenses.id, e.body.id))).rejects.toThrow();
      await expect(h.db.update(expenses).set({ amount: 1 }).where(eq(expenses.id, a_id()))).rejects.toThrow();
      function a_id() {
        return e.body.id;
      }
    });
  });

  describe('daily report', () => {
    beforeAll(async () => {
      // Activity today: transfer to branch, sales at both outlets, wastage, production.
      const t = await h.api('POST', '/transfers', { token: owner, body: { fromOutletId: MAIN, toOutletId: SO, lines: [{ itemId: h.seed.products['COK-CHOCCHIP'], quantity: 10 }] } });
      await h.api('POST', `/transfers/${t.body.id}/dispatch`, { token: owner });
      await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: {} });
      await h.api('POST', '/sales', { token: cashier, body: { outletId: SO, items: [{ productItemId: h.seed.products['COK-CHOCCHIP'], quantity: 4 }], payments: [{ method: 'CASH', amount: 12000 }] } }); // 12000
      await h.api('POST', '/sales', { token: cashier, body: { outletId: SO, items: [{ productItemId: h.seed.products['COK-CHOCCHIP'], quantity: 1 }], payments: [{ method: 'WALLET', amount: 3000, reference: 'WAL-103' }] } }); // 3000
      await h.api('POST', '/sales', { token: owner, body: { outletId: MAIN, items: [{ productItemId: h.seed.products['BRD-WHITE'], quantity: 3 }], payments: [{ method: 'CASH', amount: 24000 }] } }); // 24000
      const v = await h.api('POST', '/sales', { token: owner, body: { outletId: MAIN, items: [{ productItemId: h.seed.products['BRD-WHITE'], quantity: 1 }], payments: [{ method: 'CASH', amount: 8000 }] } });
      await h.api('POST', `/sales/${v.body.id}/void`, { token: owner, body: { reason: 'Test void' } });
      await h.api('POST', '/inventory/adjustments', { token: cashier, body: { outletId: SO, itemId: h.seed.products['COK-CHOCCHIP'], quantityDelta: -2, reason: 'EXPIRED' } });
      await h.api('POST', '/production-batches', { token: owner, body: { outletId: MAIN, productItemId: h.seed.products['PST-CROISSANT'], producedQuantity: 24 } });
    });

    it('owner gets per-outlet and consolidated figures that match the transactions', async () => {
      const r = await h.api('GET', '/reports/daily', { token: owner });
      expect(r.status).toBe(200);
      expect(r.body.date).toBe(businessDate('Asia/Kathmandu'));
      const main = r.body.outlets.find((o: { outlet: { id: string } }) => o.outlet.id === MAIN);
      const branch = r.body.outlets.find((o: { outlet: { id: string } }) => o.outlet.id === SO);

      expect(main.sales).toMatchObject({ billCount: 1, netSales: 24000, voidedCount: 1, voidedAmount: 8000 });
      expect(branch.sales).toMatchObject({ billCount: 2, netSales: 15000, voidedCount: 0 });
      expect(r.body.consolidated.netSales).toBe(39000);
      expect(r.body.consolidated.billCount).toBe(3);

      // payments include order advances/balances/refunds taken today
      expect(branch.payments.bySource.SALE).toBe(15000);
      expect(branch.payments.byMethod.WALLET).toBe(3000);
      expect(main.payments.bySource.SALE).toBe(24000); // voided bill: +8000 and -8000

      expect(main.expenses.total).toBe(250000); // voided expense excluded
      expect(branch.expenses.total).toBe(15000);
      expect(r.body.consolidated.expenses).toBe(265000);

      expect(branch.wastage.lines[0]).toMatchObject({ reason: 'EXPIRED', quantity: 2, estimatedValue: 6000 });
      expect(main.production[0]).toMatchObject({ name: 'Butter Croissant', quantity: 24 });
      expect(main.ingredientsUsed.length).toBeGreaterThan(0);
      expect(main.transfers.dispatched.quantity).toBe(10);
      expect(branch.transfers.received.quantity).toBe(10);
      expect(branch.topProducts[0]).toMatchObject({ name: 'Chocolate Chip Cookie', quantity: 5, revenue: 15000 });
      expect(Array.isArray(r.body.lowStock)).toBe(true);
      expect(r.body.ordersDue).toEqual([]); // orders above are due in two days or closed
    });

    it('owner can view a single outlet; cashier is limited to the branch', async () => {
      const mainOnly = await h.api('GET', `/reports/daily?outletId=${MAIN}`, { token: owner });
      expect(mainOnly.body.outlets).toHaveLength(1);
      expect(mainOnly.body.consolidated.netSales).toBe(24000);
      const c = await h.api('GET', '/reports/daily', { token: cashier });
      expect(c.body.outlets.map((o: { outlet: { id: string } }) => o.outlet.id)).toEqual([SO]);
      expect(c.body.consolidated.netSales).toBe(15000);
      expect((await h.api('GET', `/reports/daily?outletId=${MAIN}`, { token: cashier })).status).toBe(403);
    });

    it('rejects future dates; past days with no activity are zero', async () => {
      expect((await h.api('GET', '/reports/daily?date=2999-01-01', { token: owner })).status).toBe(400);
      const past = await h.api('GET', '/reports/daily?date=2020-01-01', { token: owner });
      expect(past.body.consolidated.netSales).toBe(0);
      expect(past.body.isFinal).toBe(true);
    });

    it('sales trend returns one entry per day', async () => {
      const r = await h.api('GET', '/reports/sales-trend?days=7', { token: owner });
      expect(r.body.days).toHaveLength(7);
      const today = r.body.rows.filter((x: { day: string }) => x.day === r.body.to);
      expect(today.reduce((t: number, x: { netSales: number }) => t + x.netSales, 0)).toBe(39000);
    });
  });
});
