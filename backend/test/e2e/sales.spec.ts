import { eq, sql } from 'drizzle-orm';
import { payments, saleItems, sales } from '../../src/db/schema';
import { findLedgerMismatches } from '../../src/modules/inventory/stock-ledger';
import { Harness } from '../helpers/harness';

describe('Sales and billing', () => {
  let h: Harness;
  let owner: string;
  let cashier: string;
  let MAIN: string;
  let SO: string;
  let BREAD: string;
  let COOKIE: string;

  beforeAll(async () => {
    h = await Harness.start();
    owner = await h.ownerToken();
    cashier = await h.cashierToken();
    MAIN = h.seed.outlets.main;
    SO = h.seed.outlets.branch;
    BREAD = h.seed.products['BRD-WHITE']; // Rs 80 = 8000
    COOKIE = h.seed.products['COK-CHOCCHIP']; // Rs 30 = 3000
    // stock the branch: 10 bread, 20 cookies
    const t = await h.api('POST', '/transfers', { token: owner, body: { fromOutletId: MAIN, toOutletId: SO, lines: [{ itemId: BREAD, quantity: 10 }, { itemId: COOKIE, quantity: 20 }] } });
    await h.api('POST', `/transfers/${t.body.id}/dispatch`, { token: owner });
    await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: {} });
  });
  afterAll(async () => {
    expect(await findLedgerMismatches(h.db)).toEqual([]);
    await h.stop();
  });

  const sell = (body: Record<string, unknown>, token = cashier) => h.api('POST', '/sales', { token, body: { outletId: SO, ...body } });

  it('cash sale: correct totals, change, receipt data and branch stock only', async () => {
    const mainBread = await h.balance(MAIN, BREAD);
    const r = await sell({ items: [{ productItemId: BREAD, quantity: 2 }, { productItemId: COOKIE, quantity: 3 }], payments: [{ method: 'CASH', amount: 30000 }] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ subtotal: 25000, discountTotal: 0, taxTotal: 0, grandTotal: 25000, changeDue: 5000, status: 'COMPLETED' });
    expect(r.body.billNo).toMatch(/^B-SO1-\d{4}-000001$/);
    expect(r.body.payments).toEqual([expect.objectContaining({ method: 'CASH', amount: 25000 })]);
    expect(r.body.lines).toHaveLength(2);
    expect(r.body.outlet.name).toBe('City Branch');
    expect(r.body.cashier).toBe('Branch Cashier');
    expect(await h.balance(SO, BREAD)).toBe(8);
    expect(await h.balance(SO, COOKIE)).toBe(17);
    expect(await h.balance(MAIN, BREAD)).toBe(mainBread); // other outlet untouched
  });

  it('digital payment sale (wallet) with reference; bill numbers are sequential', async () => {
    const r = await sell({ items: [{ productItemId: COOKIE, quantity: 1 }], payments: [{ method: 'WALLET', amount: 3000, reference: 'WAL-7781' }] });
    expect(r.status).toBe(201);
    expect(r.body.billNo).toMatch(/-000002$/);
    expect(r.body.payments[0]).toMatchObject({ method: 'WALLET', amount: 3000, reference: 'WAL-7781' });
  });

  it('split payment card + cash', async () => {
    const r = await sell({ items: [{ productItemId: BREAD, quantity: 1 }], payments: [{ method: 'CARD', amount: 5000, reference: 'APPR-55' }, { method: 'CASH', amount: 5000 }] });
    expect(r.body.payments.map((p: { amount: number }) => p.amount)).toEqual([5000, 3000]);
    expect(r.body.changeDue).toBe(2000);
  });

  it('server prices win: the client cannot send its own price', async () => {
    const r = await sell({ items: [{ productItemId: BREAD, quantity: 1, unitPrice: 1 }], payments: [{ method: 'CASH', amount: 8000 }] });
    expect(r.status).toBe(201);
    expect(r.body.lines[0].unitPrice).toBe(8000);
  });

  it('applies tax from the product', async () => {
    await h.api('PATCH', `/products/${COOKIE}`, { token: owner, body: { taxRateBp: 1300 } });
    const r = await sell({ items: [{ productItemId: COOKIE, quantity: 2 }], payments: [{ method: 'CASH', amount: 10000 }] });
    expect(r.body).toMatchObject({ subtotal: 6000, taxTotal: 780, grandTotal: 6780 });
    await h.api('PATCH', `/products/${COOKIE}`, { token: owner, body: { taxRateBp: 0 } });
  });

  it('failed sale (short of stock) saves nothing and does not use a bill number', async () => {
    const billsBefore = (await h.db.select({ c: sql<number>`count(*)::int` }).from(sales))[0].c;
    const cookies = await h.balance(SO, COOKIE);
    const r = await sell({ items: [{ productItemId: COOKIE, quantity: 1 }, { productItemId: BREAD, quantity: 500 }], payments: [{ method: 'CASH', amount: 10_000_000 }] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await h.balance(SO, COOKIE)).toBe(cookies);
    expect((await h.db.select({ c: sql<number>`count(*)::int` }).from(sales))[0].c).toBe(billsBefore);
    const next = await sell({ items: [{ productItemId: COOKIE, quantity: 1 }], payments: [{ method: 'CASH', amount: 3000 }] });
    const n = (s: string) => Number(s.split('-').pop());
    const last = await h.api('GET', `/sales?outletId=${SO}&limit=2`, { token: cashier });
    expect(n(next.body.billNo)).toBe(n(last.body[1].billNo) + 1); // no gap
  });

  it('rejects short payment and unknown products', async () => {
    const short = await sell({ items: [{ productItemId: BREAD, quantity: 1 }], payments: [{ method: 'CASH', amount: 100 }] });
    expect(short.status).toBe(400);
    const unknown = await sell({ items: [{ productItemId: '6c3f1f1e-1c1d-4e7b-9b51-2b4a3c2d1e0f', quantity: 1 }], payments: [{ method: 'CASH', amount: 100 }] });
    expect(unknown.status).toBe(400);
  });

  it('enforces the cashier discount limit (10%) but lets the owner give more', async () => {
    const tooMuch = await sell({ items: [{ productItemId: BREAD, quantity: 1, discountAmount: 1000 }], payments: [{ method: 'CASH', amount: 7000 }] });
    expect(tooMuch.status).toBe(403);
    expect(tooMuch.body.error.code).toBe('DISCOUNT_LIMIT');
    const ok = await sell({ items: [{ productItemId: BREAD, quantity: 1, discountAmount: 800 }], payments: [{ method: 'CASH', amount: 7200 }] });
    expect(ok.status).toBe(201);
    const ownerSale = await sell({ items: [{ productItemId: BREAD, quantity: 1, discountAmount: 4000 }], payments: [{ method: 'CASH', amount: 4000 }] }, owner);
    expect(ownerSale.status).toBe(201);
  });

  it('a retried request with the same clientRef does not create a second bill', async () => {
    const body = { clientRef: 'pos-retry-0001', items: [{ productItemId: COOKIE, quantity: 1 }], payments: [{ method: 'CASH', amount: 3000 }] };
    const stock = await h.balance(SO, COOKIE);
    const a = await sell(body);
    const b = await sell(body);
    expect(a.body.id).toBe(b.body.id);
    expect(b.body.replayed).toBe(true);
    expect(await h.balance(SO, COOKIE)).toBe(stock - 1);
  });

  it('concurrent sales of the last units: exactly one succeeds', async () => {
    const left = await h.balance(SO, BREAD);
    const attempt = () => sell({ items: [{ productItemId: BREAD, quantity: left }], payments: [{ method: 'CASH', amount: left * 8000 }] });
    const results = await Promise.all([attempt(), attempt(), attempt()]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await h.balance(SO, BREAD)).toBe(0);
  });

  it('cashier cannot sell at MAIN or void; owner voids, stock and money are reversed', async () => {
    expect((await h.api('POST', '/sales', { token: cashier, body: { outletId: MAIN, items: [{ productItemId: COOKIE, quantity: 1 }], payments: [{ method: 'CASH', amount: 3000 }] } })).status).toBe(403);
    const s = await sell({ items: [{ productItemId: COOKIE, quantity: 2 }], payments: [{ method: 'CASH', amount: 6000 }] });
    const stock = await h.balance(SO, COOKIE);
    expect((await h.api('POST', `/sales/${s.body.id}/void`, { token: cashier, body: { reason: 'mistake' } })).status).toBe(403);
    const v = await h.api('POST', `/sales/${s.body.id}/void`, { token: owner, body: { reason: 'Customer returned immediately' } });
    expect(v.body.status).toBe('VOIDED');
    expect(await h.balance(SO, COOKIE)).toBe(stock + 2);
    expect(v.body.payments.reduce((t: number, p: { amount: number }) => t + p.amount, 0)).toBe(0);
    expect((await h.api('POST', `/sales/${s.body.id}/void`, { token: owner, body: { reason: 'again' } })).status).toBe(409);
  });

  it('completed sales cannot be deleted or rewritten, even with direct SQL', async () => {
    const [s] = await h.db.select().from(sales).where(eq(sales.status, 'COMPLETED')).limit(1);
    await expect(h.db.delete(sales).where(eq(sales.id, s.id))).rejects.toThrow();
    await expect(h.db.update(sales).set({ grandTotal: 1 }).where(eq(sales.id, s.id))).rejects.toThrow();
    await expect(h.db.delete(saleItems).where(eq(saleItems.saleId, s.id))).rejects.toThrow();
    await expect(h.db.update(payments).set({ amount: 1 }).where(eq(payments.saleId, s.id))).rejects.toThrow();
  });

  it('cashier sees only branch sales in history; cannot open a MAIN sale', async () => {
    const own = await sell({ items: [{ productItemId: COOKIE, quantity: 1 }], payments: [{ method: 'CASH', amount: 3000 }] });
    expect(own.status).toBe(201);
    await h.api('POST', '/inventory/adjustments', { token: owner, body: { outletId: MAIN, itemId: COOKIE, quantityDelta: 5, reason: 'COUNT_CORRECTION', note: 'found' } });
    const mainSale = await h.api('POST', '/sales', { token: owner, body: { outletId: MAIN, items: [{ productItemId: COOKIE, quantity: 1 }], payments: [{ method: 'CASH', amount: 3000 }] } });
    expect(mainSale.body.billNo).toMatch(/^B-MAIN-/);
    const list = await h.api('GET', '/sales', { token: cashier });
    expect(list.body.every((s: { outletId: string }) => s.outletId === SO)).toBe(true);
    expect((await h.api('GET', `/sales/${mainSale.body.id}`, { token: cashier })).status).toBe(404);
  });
});
