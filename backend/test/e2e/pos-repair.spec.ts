import { count, eq, like } from 'drizzle-orm';
import { loadConfig } from '../../src/config';
import { Passwords } from '../../src/common/passwords';
import { ensureDevAccounts } from '../../src/db/dev-accounts';
import { userOutlets, users } from '../../src/db/schema';
import { findLedgerMismatches } from '../../src/modules/inventory/stock-ledger';
import { CASHIER_PASSWORD, Harness } from '../helpers/harness';

/**
 * Repairs from the POS/database review: development plain-text accounts, self-service password
 * change, verified digital payments (eSewa / Khalti need a reference), the payment-method filter,
 * the sales breakdown report and product images.
 */
describe('POS repair', () => {
  describe('development plain-text accounts (AUTH_DEV_PLAINTEXT=true)', () => {
    let h: Harness;
    const dev = new Passwords('dev-plaintext');
    beforeAll(async () => {
      h = await Harness.start({ AUTH_DEV_PLAINTEXT: 'true' });
    });
    afterAll(() => h.stop());

    it('creates owner/owner and cashier/cashier without duplicating anyone, however often it runs', async () => {
      const before = (await h.db.select({ n: count() }).from(users))[0].n;
      for (let i = 0; i < 3; i++) await ensureDevAccounts(h.db, dev, { reset: true });
      expect((await h.db.select({ n: count() }).from(users))[0].n).toBe(before);
      expect((await h.login('owner', 'owner')).status).toBe(200);
      const c = await h.login('cashier', 'cashier');
      expect(c.status).toBe(200);
      expect(c.body.user).toMatchObject({ role: 'CASHIER', employeeId: 'EMP002' });
      expect((await h.login('EMP001', 'owner')).status).toBe(200);
    });

    it('stores the password as plain text in the database but never returns it from the API', async () => {
      const [u] = await h.db.select().from(users).where(eq(users.username, 'cashier'));
      expect(u.passwordHash).toBe('plain:cashier');
      const owner = (await h.login('owner', 'owner')).token!;
      const list = await h.api('GET', '/users', { token: owner });
      const text = JSON.stringify(list.body);
      expect(text).not.toContain('plain:');
      expect(text).not.toMatch(/passwordHash|password_hash/);
    });

    it('wrong passwords are still refused', async () => {
      expect((await h.login('cashier', 'Cashier')).status).toBe(401);
      expect((await h.login('owner', 'cashier')).status).toBe(401);
    });

    it('the owner changes the cashier password; the cashier then changes their own', async () => {
      const owner = (await h.login('owner', 'owner')).token!;
      const res = await h.api('POST', `/users/${h.seed.cashierId}/password`, { token: owner, body: { password: 'Branch-pass-2027' } });
      expect(res.status).toBe(200);
      expect((await h.login('cashier', 'cashier')).status).toBe(401);
      const t = (await h.login('cashier', 'Branch-pass-2027')).token!;
      expect((await h.api('POST', '/auth/password', { token: t, body: { currentPassword: 'wrong-one-1', newPassword: 'Another-pass-1' } })).status).toBe(401);
      expect((await h.api('POST', '/auth/password', { token: t, body: { currentPassword: 'Branch-pass-2027', newPassword: 'short' } })).status).toBe(400);
      expect((await h.api('POST', '/auth/password', { token: t, body: { currentPassword: 'Branch-pass-2027', newPassword: 'Another-pass-1' } })).status).toBe(200);
      expect((await h.api('GET', '/auth/me', { token: t })).status).toBe(200); // the session making the change stays signed in
      expect((await h.login('cashier', 'Branch-pass-2027')).status).toBe(401);
      expect((await h.login('cashier', 'Another-pass-1')).status).toBe(200);
      // a restart (create-if-missing) does not undo a changed password
      await ensureDevAccounts(h.db, dev, { reset: false });
      expect((await h.login('cashier', 'Another-pass-1')).status).toBe(200);
      // the explicit dev:accounts command restores cashier/cashier
      await ensureDevAccounts(h.db, dev, { reset: true });
      expect((await h.login('cashier', 'cashier')).status).toBe(200);
    });

    it('adds a missing cashier account to an existing database, at the branch, with a free employee ID', async () => {
      // An older database whose cashier was called cashier1
      await h.db.update(users).set({ username: 'cashier1' }).where(eq(users.id, h.seed.cashierId));
      const r = await ensureDevAccounts(h.db, dev, { reset: false });
      expect(r.created).toEqual(['cashier']);
      const [c] = await h.db.select().from(users).where(eq(users.username, 'cashier'));
      expect(c.employeeId).toMatch(/^EMP\d{3}$/);
      expect(c.employeeId).not.toBe('EMP002');
      const assigned = await h.db.select().from(userOutlets).where(eq(userOutlets.userId, c.id));
      expect(assigned.map((a) => a.outletId)).toEqual([h.seed.outlets.branch]);
      expect((await ensureDevAccounts(h.db, dev, { reset: false })).created).toEqual([]);
      expect((await h.login('cashier', 'cashier')).status).toBe(200);
    });
  });

  describe('normal (argon2) mode', () => {
    let h: Harness;
    beforeAll(async () => {
      h = await Harness.start();
    });
    afterAll(() => h.stop());

    it('a plain-text password left in the database cannot be used to sign in', async () => {
      await h.db.update(users).set({ passwordHash: 'plain:cashier' }).where(eq(users.id, h.seed.cashierId));
      expect((await h.login('cashier', 'cashier')).status).toBe(401);
      expect((await h.login('cashier', 'plain:cashier')).status).toBe(401);
    });

    it('passwords set in normal mode are argon2id hashes', async () => {
      const owner = await h.ownerToken();
      await h.api('POST', `/users/${h.seed.cashierId}/password`, { token: owner, body: { password: CASHIER_PASSWORD } });
      const rows = await h.db.select().from(users).where(like(users.passwordHash, 'plain:%'));
      expect(rows).toHaveLength(0);
      const [c] = await h.db.select().from(users).where(eq(users.id, h.seed.cashierId));
      expect(c.passwordHash).toMatch(/^\$argon2id\$/);
    });

    it('ensureDevAccounts refuses to run outside development plain-text mode', async () => {
      await expect(ensureDevAccounts(h.db, new Passwords(), { reset: true })).rejects.toThrow(/AUTH_DEV_PLAINTEXT/);
    });
  });

  describe('configuration guards', () => {
    const base = { DATABASE_URL: 'postgres://u:p@db.example.com:5432/bakery' } as NodeJS.ProcessEnv;
    it('refuses plain-text passwords in production', () => {
      expect(() => loadConfig({ ...base, NODE_ENV: 'production', AUTH_DEV_PLAINTEXT: 'true' })).toThrow(/AUTH_DEV_PLAINTEXT/);
      expect(loadConfig({ ...base, NODE_ENV: 'development', AUTH_DEV_PLAINTEXT: 'true' }).authDevPlaintext).toBe(true);
      expect(loadConfig({ ...base, NODE_ENV: 'production' }).authDevPlaintext).toBe(false);
    });
    it('refuses an embedded or localhost database in production', () => {
      expect(() => loadConfig({ DATABASE_URL: 'pglite://./.data/dev', NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toThrow(/PostgreSQL/);
      expect(() => loadConfig({ DATABASE_URL: 'postgres://u:p@localhost:5432/b', NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toThrow(/localhost/);
    });
    it('reads the Render-style settings', () => {
      const c = loadConfig({ ...base, PORT: '10000', DATABASE_SSL: 'require', MIGRATE_ON_START: 'true', SEED_ON_START: 'true' });
      expect(c).toMatchObject({ port: 10000, databaseSsl: 'require', migrateOnStart: true, seedOnStart: true });
      expect(loadConfig(base).databaseSsl).toBe('disable');
      expect(() => loadConfig({ ...base, DATABASE_SSL: 'maybe' })).toThrow();
    });
  });

  describe('payments, sales history and reports', () => {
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
      BREAD = h.seed.products['BRD-WHITE']; // 8000
      COOKIE = h.seed.products['COK-CHOCCHIP']; // 3000
      const t = await h.api('POST', '/transfers', { token: owner, body: { fromOutletId: MAIN, toOutletId: SO, lines: [{ itemId: BREAD, quantity: 10 }, { itemId: COOKIE, quantity: 20 }] } });
      await h.api('POST', `/transfers/${t.body.id}/dispatch`, { token: owner });
      await h.api('POST', `/transfers/${t.body.id}/receive`, { token: cashier, body: {} });
    });
    afterAll(async () => {
      expect(await findLedgerMismatches(h.db)).toEqual([]);
      await h.stop();
    });

    const sell = (payments: unknown[], items = [{ productItemId: BREAD, quantity: 1 }], token = cashier, outletId = SO) =>
      h.api('POST', '/sales', { token, body: { outletId, items, payments } });

    it('a digital payment without a confirmed transaction reference is refused, and no stock moves', async () => {
      const before = await h.balance(SO, BREAD);
      for (const method of ['ESEWA', 'KHALTI', 'CARD', 'BANK_TRANSFER', 'WALLET']) {
        const r = await sell([{ method, amount: 8000 }]);
        expect(r.status).toBe(400);
        expect(JSON.stringify(r.body)).toMatch(/reference/);
        expect((await sell([{ method, amount: 8000, reference: 'ab' }])).status).toBe(400);
      }
      expect(await h.balance(SO, BREAD)).toBe(before);
    });

    it('records eSewa and Khalti payments with their references', async () => {
      const e = await sell([{ method: 'ESEWA', amount: 8000, reference: 'ESW-000123' }]);
      expect(e.status).toBe(201);
      expect(e.body.payments).toEqual([expect.objectContaining({ method: 'ESEWA', amount: 8000, reference: 'ESW-000123' })]);
      const k = await sell([{ method: 'KHALTI', amount: 5000, reference: 'KH-9981' }, { method: 'CASH', amount: 9000 }], [{ productItemId: COOKIE, quantity: 2 }, { productItemId: BREAD, quantity: 1 }]);
      expect(k.status).toBe(201);
      expect(k.body.grandTotal).toBe(14000);
      expect(k.body.changeDue).toBe(0);
      expect(k.body.payments.map((p: { method: string }) => p.method).sort()).toEqual(['CASH', 'KHALTI']);
    });

    it('sales history filters by payment method and shows the methods of each bill', async () => {
      await sell([{ method: 'CASH', amount: 10000 }]);
      const esewa = await h.api('GET', '/sales?method=ESEWA', { token: owner });
      expect(esewa.status).toBe(200);
      expect(esewa.body).toHaveLength(1);
      expect(esewa.body[0].paymentMethods).toBe('ESEWA');
      const khalti = await h.api('GET', '/sales?method=KHALTI', { token: owner });
      expect(khalti.body).toHaveLength(1);
      expect(khalti.body[0].paymentMethods.split(',').sort()).toEqual(['CASH', 'KHALTI']);
      const cash = await h.api('GET', '/sales?method=CASH', { token: owner });
      expect(cash.body.length).toBe(2);
      expect((await h.api('GET', '/sales?method=BITCOIN', { token: owner })).status).toBe(400);
      // invoice-number search still works together with the filter
      const billNo = esewa.body[0].billNo as string;
      expect((await h.api('GET', `/sales?q=${encodeURIComponent(billNo)}&method=ESEWA`, { token: owner })).body).toHaveLength(1);
    });

    it('sales breakdown: product, cashier, outlet and payment-method totals all add up to net sales', async () => {
      await sell([{ method: 'CASH', amount: 16000 }], [{ productItemId: BREAD, quantity: 2 }], owner, MAIN);
      const v = await sell([{ method: 'CASH', amount: 3000 }], [{ productItemId: COOKIE, quantity: 1 }]);
      expect((await h.api('POST', `/sales/${v.body.id}/void`, { token: owner, body: { reason: 'Rang up by mistake' } })).status).toBe(200);

      const r = await h.api('GET', '/reports/sales-breakdown', { token: owner });
      expect(r.status).toBe(200);
      const b = r.body;
      // completed: 8000 (eSewa) + 14000 (Khalti+cash) + 8000 (cash) + 16000 (main) = 46000
      expect(b.totals).toMatchObject({ bills: 4, netSales: 46000, voidedCount: 1 });
      const sum = (rows: { netSales?: number; amount?: number }[], k: 'netSales' | 'amount') => rows.reduce((s, x) => s + Number(x[k]), 0);
      expect(sum(b.byProduct, 'netSales')).toBe(46000);
      expect(sum(b.byCashier, 'netSales')).toBe(46000);
      expect(sum(b.byOutlet, 'netSales')).toBe(46000);
      expect(sum(b.byMethod, 'amount')).toBe(46000);
      expect(b.byProduct.find((p: { sku: string }) => p.sku === 'BRD-WHITE')).toMatchObject({ quantity: 5, netSales: 40000 });
      expect(b.byMethod.find((m: { method: string }) => m.method === 'ESEWA')).toMatchObject({ amount: 8000, payments: 1 });
      expect(b.byOutlet.find((o: { code: string }) => o.code === 'SO1')).toMatchObject({ bills: 3, netSales: 30000, voidedCount: 1 });
      expect(b.byCashier.find((c: { employeeId: string }) => c.employeeId === 'EMP001')).toMatchObject({ bills: 1, netSales: 16000 });
    });

    it('the cashier sees only their branch in the breakdown and cannot ask for the main outlet', async () => {
      const r = await h.api('GET', '/reports/sales-breakdown', { token: cashier });
      expect(r.status).toBe(200);
      expect(r.body.byOutlet.map((o: { code: string }) => o.code)).toEqual(['SO1']);
      expect(r.body.totals.netSales).toBe(30000);
      expect((await h.api('GET', `/reports/sales-breakdown?outletId=${MAIN}`, { token: cashier })).status).toBe(403);
      expect((await h.api('GET', '/reports/sales-breakdown?from=2026-01-10&to=2026-01-01', { token: owner })).status).toBe(400);
    });

    it('products carry an optional image URL (https or a site path only)', async () => {
      const ok = await h.api('PATCH', `/products/${BREAD}`, { token: owner, body: { imageUrl: 'https://cdn.example.com/bread.jpg' } });
      expect(ok.status).toBe(200);
      const list = await h.api('GET', '/products', { token: cashier });
      expect(list.body.find((p: { id: string }) => p.id === BREAD)).toMatchObject({ imageUrl: 'https://cdn.example.com/bread.jpg', sku: 'BRD-WHITE' });
      for (const bad of ['javascript:alert(1)', 'http://insecure.example.com/x.jpg', 'data:image/png;base64,AAAA']) {
        expect((await h.api('PATCH', `/products/${BREAD}`, { token: owner, body: { imageUrl: bad } })).status).toBe(400);
      }
      expect((await h.api('PATCH', `/products/${BREAD}`, { token: owner, body: { imageUrl: '' } })).status).toBe(200);
      expect((await h.api('GET', `/products/${BREAD}`, { token: owner })).body.imageUrl).toBeNull();
      expect((await h.api('PATCH', `/products/${BREAD}`, { token: cashier, body: { imageUrl: '/img/x.jpg' } })).status).toBe(403);
    });
  });
});
