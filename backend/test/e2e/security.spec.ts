import { auditLogs, stockMovements } from '../../src/db/schema';
import { Harness } from '../helpers/harness';

/** Role / outlet authorisation matrix and general API hardening. */
describe('Security', () => {
  let h: Harness;
  let owner: string;
  let cashier: string;
  const X = '6c3f1f1e-1c1d-4e7b-9b51-2b4a3c2d1e0f';

  beforeAll(async () => {
    h = await Harness.start();
    owner = await h.ownerToken();
    cashier = await h.cashierToken();
  });
  afterAll(() => h.stop());

  const ownerOnly: [string, string, unknown?][] = [
    ['GET', '/users'],
    ['POST', '/users', { username: 'evil', fullName: 'Evil', role: 'OWNER', password: 'Password1234' }],
    ['PATCH', `/users/${X}`, { isActive: false }],
    ['POST', '/outlets', { code: 'X1', name: 'X', type: 'MAIN' }],
    ['POST', '/categories', { name: 'X' }],
    ['POST', '/products', {}],
    ['GET', '/ingredients'],
    ['POST', '/ingredients', {}],
    ['POST', '/recipes', {}],
    ['GET', '/production-batches'],
    ['POST', '/production-batches', {}],
    ['POST', '/purchases', {}],
    ['GET', '/purchases'],
    ['GET', '/inventory/reconciliation'],
    ['POST', `/sales/${X}/void`, { reason: 'xxx' }],
    ['POST', `/transfers/${X}/close-short`, { reason: 'xxx' }],
    ['POST', `/orders/${X}/status`, { status: 'READY' }],
    ['POST', `/orders/${X}/cancel`, { reason: 'xxx' }],
    ['POST', `/expenses/${X}/void`, { reason: 'xxx' }],
    ['GET', '/audit-logs'],
    ['POST', `/users/${X}/password`, { password: 'Password1234' }],
    ['POST', '/users', { username: 'evil2', fullName: 'Evil', role: 'CASHIER', password: 'Password1234', outletIds: [] }],
  ];

  // Rows are padded to 3 values: with fewer, jest treats the 3rd callback parameter as `done`.
  it.each(ownerOnly.map(([m, u, b]) => [m, u, b ?? null] as const))('cashier gets 403 on %s %s', async (method, url, body) => {
    const r = await h.api(method as 'GET', url, { token: cashier, body: body ?? undefined });
    expect(r.status).toBe(403);
  });

  const authed: [string, string][] = [
    ['GET', '/auth/me'],
    ['GET', '/products'],
    ['GET', '/inventory/balances'],
    ['GET', '/sales'],
    ['POST', '/sales'],
    ['GET', '/transfers'],
    ['GET', '/customers'],
    ['GET', '/orders'],
    ['GET', '/expenses'],
    ['GET', '/reports/daily'],
    ['GET', '/notifications'],
    ['GET', '/users'],
  ];

  it.each(authed)('unauthenticated %s %s -> 401', async (method, url) => {
    expect((await h.api(method as 'GET', url)).status).toBe(401);
  });

  it('cashier session is pinned to the branch for every outlet-scoped read', async () => {
    const MAIN = h.seed.outlets.main;
    for (const url of [`/inventory/balances?outletId=${MAIN}`, `/inventory/movements?outletId=${MAIN}`, `/sales?outletId=${MAIN}`, `/transfers?outletId=${MAIN}`, `/expenses?outletId=${MAIN}`, `/reports/daily?outletId=${MAIN}`, `/products?outletId=${MAIN}`]) {
      const r = await h.api('GET', url, { token: cashier });
      expect([url, r.status]).toEqual([url, 403]);
    }
  });

  it('cashier never sees ingredient movements from the main outlet', async () => {
    const r = await h.api('GET', '/inventory/movements', { token: cashier });
    expect(r.body.every((m: { outletId: string }) => m.outletId === h.seed.outlets.branch)).toBe(true);
  });

  it('outlet directory lets a cashier address a request to main, without contact details', async () => {
    const own = await h.api('GET', '/outlets', { token: cashier });
    expect(own.body.map((o: { id: string }) => o.id)).toEqual([h.seed.outlets.branch]);
    const dir = await h.api('GET', '/outlets/directory', { token: cashier });
    expect(dir.status).toBe(200);
    expect(dir.body.map((o: { id: string }) => o.id).sort()).toEqual([h.seed.outlets.main, h.seed.outlets.branch].sort());
    for (const o of dir.body) expect(Object.keys(o).sort()).toEqual(['code', 'id', 'name', 'type']);
    expect((await h.api('GET', '/outlets/directory')).status).toBe(401);
  });

  it('owner changing their own password keeps this session but ends their other sessions', async () => {
    const created = await h.api('POST', '/users', { token: owner, body: { username: 'second.owner', fullName: 'Second Owner', role: 'OWNER', password: 'Second-pass-1' } });
    const login = (password: string) => h.login('second.owner', password);
    const here = (await login('Second-pass-1')).token;
    const elsewhere = (await login('Second-pass-1')).token;
    const r = await h.api('POST', `/users/${created.body.id}/password`, { token: here, body: { password: 'Changed-pass-2' } });
    expect(r.status).toBe(200);
    expect((await h.api('GET', '/auth/me', { token: here })).status).toBe(200);
    expect((await h.api('GET', '/auth/me', { token: elsewhere })).status).toBe(401);
    expect((await login('Second-pass-1')).status).toBe(401);
    expect((await login('Changed-pass-2')).status).toBe(200);
    h.resetRateLimits();
  });

  it('server-side emergency reset (CLI) sets a new owner password, unlocks and signs out everywhere', async () => {
    const { resetOwnerPassword } = await import('../../src/db/reset-owner');
    const t = (await h.login('second.owner', 'Changed-pass-2')).token;
    await expect(resetOwnerPassword(h.db, 'second.owner', 'short')).rejects.toThrow(/at least 10/);
    await expect(resetOwnerPassword(h.db, 'cashier1', 'Valid-pass-123')).rejects.toThrow(/No owner/);
    await resetOwnerPassword(h.db, 'Second.Owner', 'Rescue-pass-9');
    expect((await h.api('GET', '/auth/me', { token: t })).status).toBe(401);
    expect((await h.login('second.owner', 'Rescue-pass-9')).status).toBe(200);
    h.resetRateLimits();
  });

  it('rejects malformed ids, bodies and oversized values', async () => {
    expect((await h.api('GET', '/sales/not-a-uuid', { token: owner })).status).toBe(400);
    expect((await h.api('POST', '/sales', { token: owner, body: { outletId: 'x', items: [], payments: [] } })).body.error.code).toBe('VALIDATION_ERROR');
    expect((await h.api('POST', '/customers', { token: owner, body: { fullName: 'A'.repeat(500), phone: '9800000000' } })).status).toBe(400);
    expect((await h.api('GET', '/inventory/movements?limit=100000', { token: owner })).status).toBe(400);
  });

  it('search input is parameterised (no SQL injection)', async () => {
    const r = await h.api('GET', `/products?q=${encodeURIComponent("' OR 1=1; DROP TABLE sales; --")}`, { token: owner });
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
    expect((await h.api('GET', '/sales', { token: owner })).status).toBe(200);
  });

  it('errors never leak stack traces or SQL', async () => {
    const r = await h.api('POST', '/products', { token: owner, body: { sku: 'NEW-1', name: 'New', categoryId: X, sellingPrice: 100 } });
    expect(r.status).toBe(409); // unknown category -> FK violation mapped
    expect(JSON.stringify(r.body)).not.toMatch(/insert into|stack|at \w+ \(/i);
  });

  it('a session token for one user cannot be used after the user is deactivated', async () => {
    const created = await h.api('POST', '/users', { token: owner, body: { username: 'temp.owner', fullName: 'Temp', role: 'OWNER', password: 'Temp-pass-123' } });
    const t = (await h.login('temp.owner', 'Temp-pass-123')).token;
    await h.api('PATCH', `/users/${created.body.id}`, { token: owner, body: { isActive: false } });
    expect((await h.api('GET', '/auth/me', { token: t })).status).toBe(401);
  });

  it('owner cannot deactivate themselves', async () => {
    const me = await h.api('GET', '/auth/me', { token: owner });
    expect((await h.api('PATCH', `/users/${me.body.user.id}`, { token: owner, body: { isActive: false } })).status).toBe(400);
  });

  it('weak owner passwords are rejected', async () => {
    const r = await h.api('POST', '/users', { token: owner, body: { username: 'weak', fullName: 'Weak', role: 'OWNER', password: 'short' } });
    expect(r.status).toBe(400);
  });

  it('audit log and stock ledger are append-only at the database level', async () => {
    await expect(h.db.delete(auditLogs)).rejects.toThrow();
    await expect(h.db.update(stockMovements).set({ quantityDelta: 999 })).rejects.toThrow();
  });

  it('security headers are set', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-frame-options']).toBeDefined();
  });
});
