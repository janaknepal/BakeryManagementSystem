#!/usr/bin/env node
/*
 * Black-box end-to-end check of a RUNNING server over real HTTP (no test doubles).
 * Sign-in is Employee ID / username + password; the session travels in the HttpOnly cookie,
 * exactly as in the browser (the script keeps the cookie value and sends it back).
 *
 * It WRITES data (sales, transfers, a smoke-test cashier, ...). Run it only against a fresh
 * or staging database, never production:
 *
 *   SMOKE_ALLOW_WRITES=1 BASE_URL=http://127.0.0.1:3000 OWNER_PASSWORD=... node scripts/smoke-test.mjs
 *
 * Optional: OWNER_ID (Employee ID or username, default EMP001), SKIP_RATE_LIMIT=1 (skip the final
 * brute-force check, which blocks logins from this IP for a minute).
 */
import { randomBytes, randomUUID } from 'node:crypto';

const BASE = (process.env.BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const OWNER = process.env.OWNER_ID ?? process.env.OWNER_USERNAME ?? 'EMP001';
const PASSWORD = process.env.OWNER_PASSWORD;

if (process.env.SMOKE_ALLOW_WRITES !== '1') {
  console.error('Refusing to run: this script writes test data. Set SMOKE_ALLOW_WRITES=1 (staging / fresh database only).');
  process.exit(2);
}
if (!PASSWORD) {
  console.error('Set OWNER_PASSWORD.');
  process.exit(2);
}

/* ------------------------------------------------------------------ tiny test runner */
const results = [];
const timings = [];
let current = '';
async function step(name, fn) {
  current = name;
  const t0 = performance.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
  return performance.now() - t0;
}
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
function eq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** `token` is the session cookie value. State-changing calls carry the anti-CSRF header unless csrf:false. */
async function http(method, path, { token, body, headers = {}, raw = false, csrf = true } = {}) {
  const h = {};
  if (token) h.cookie = `bms_session=${token}`;
  if (method !== 'GET' && csrf) h['x-requested-with'] = 'XMLHttpRequest';
  Object.assign(h, headers);
  if (body !== undefined) h['content-type'] = 'application/json';
  const t0 = performance.now();
  const res = await fetch(`${BASE}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const ms = performance.now() - t0;
  timings.push({ route: `${method} ${path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').split('?')[0]}`, ms });
  const text = await res.text();
  let json = null;
  if (!raw) try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, body: json, text, headers: res.headers };
}
const api = (m, p, o) => http(m, `/api${p}`, o);
const expectStatus = (r, s, what) => check(r.status === s, `${what}: expected HTTP ${s}, got ${r.status} ${r.text.slice(0, 200)}`);

/** Signs in; returns the response plus the session cookie (token) the server set, if any. */
async function login(identifier, password, opts = {}) {
  const r = await api('POST', '/auth/login', { body: { identifier, password }, ...opts });
  const cookie = (r.headers.getSetCookie?.() ?? []).find((c) => c.startsWith('bms_session=')) ?? '';
  return { ...r, cookie, token: cookie.slice('bms_session='.length).split(';')[0] || undefined };
}
const newPassword = () => `Smk-${randomBytes(8).toString('base64url')}9`;

/* ------------------------------------------------------------------ run */
const ctx = {};
console.log(`Smoke test against ${BASE}\n`);

console.log('Platform');
await step('health endpoint responds', async () => {
  const r = await api('GET', '/health');
  expectStatus(r, 200, 'health');
});
if (!results.at(-1).ok) {
  console.error('\nServer not reachable - stopping.');
  process.exit(1);
}
await step('web app is served with security headers', async () => {
  const r = await http('GET', '/', { raw: true });
  expectStatus(r, 200, 'index');
  check(r.text.includes('<div id="root">'), 'index.html not served');
  check(r.headers.get('content-security-policy')?.includes("default-src 'self'"), 'CSP header missing');
  eq(r.headers.get('x-content-type-options'), 'nosniff', 'nosniff header');
  check(r.headers.get('x-frame-options') || r.headers.get('content-security-policy')?.includes('frame-ancestors'), 'clickjacking protection missing');
  check(!r.headers.get('x-powered-by'), 'x-powered-by leaks server info');
});
await step('deep links fall back to the app, unknown API routes stay JSON 404', async () => {
  const spa = await http('GET', '/transfers?open=x', { raw: true });
  expectStatus(spa, 200, 'SPA fallback');
  check(spa.text.includes('<div id="root">'), 'SPA fallback not html');
  const api404 = await api('GET', '/does-not-exist');
  expectStatus(api404, 404, 'unknown api');
  check(api404.body?.error, 'API 404 should be a JSON error');
});

console.log('\nAuthentication');
await step('wrong password and unknown user get the same message and no cookie', async () => {
  const a = await login(OWNER, 'definitely-wrong-1');
  const b = await login(`nobody-${Date.now()}`, 'definitely-wrong-1');
  expectStatus(a, 401, 'wrong password');
  expectStatus(b, 401, 'unknown user');
  eq(a.body.error.message, b.body.error.message, 'error messages must match');
  check(!a.token && !b.token, 'a failed login set a session cookie');
});
await step('owner signs in; session is an HttpOnly SameSite=Strict cookie, never in the body', async () => {
  const r = await login(OWNER, PASSWORD);
  expectStatus(r, 200, 'login');
  ctx.owner = r.token;
  check(ctx.owner, 'no session cookie');
  check(/;\s*HttpOnly/i.test(r.cookie) && /SameSite=Strict/i.test(r.cookie) && /Path=\/api/.test(r.cookie), `cookie flags: ${r.cookie.replace(ctx.owner, '<token>')}`);
  check(!r.text.includes(ctx.owner), 'token leaked in response body');
  check(!/argon2|passwordHash|password_hash/.test(r.text), 'login response exposes password data');
  const me = await api('GET', '/auth/me', { token: ctx.owner });
  eq(me.body.user.role, 'OWNER', 'role');
  ctx.outlets = me.body.outlets;
  ctx.main = ctx.outlets.find((o) => o.type === 'MAIN').id;
  ctx.branch = ctx.outlets.find((o) => o.type === 'SECONDARY').id;
});
await step('no cookie, a forged cookie or a bearer header all get 401', async () => {
  expectStatus(await api('GET', '/sales'), 401, 'no cookie');
  expectStatus(await api('GET', '/sales', { token: 'forged-token-value-0123456789abcdef0123456' }), 401, 'forged cookie');
  expectStatus(await api('GET', '/sales', { headers: { authorization: `Bearer ${ctx.owner}` } }), 401, 'bearer header');
});
await step('state-changing requests without the anti-CSRF header are refused', async () => {
  const r = await api('POST', '/expenses', { token: ctx.owner, body: {}, csrf: false });
  expectStatus(r, 403, 'no csrf header');
  eq(r.body.error.code, 'CSRF_CHECK_FAILED', 'csrf code');
});
await step('owner creates a branch cashier with Employee ID + password', async () => {
  ctx.cashierPassword = newPassword();
  const username = `smoke.c${Date.now().toString(36)}`;
  const r = await api('POST', '/users', { token: ctx.owner, body: { username, fullName: 'Smoke Cashier', role: 'CASHIER', password: ctx.cashierPassword, outletIds: [ctx.branch] } });
  expectStatus(r, 201, 'create cashier');
  check(/^[A-Z0-9-]{3,20}$/.test(r.body.employeeId), `employee id ${r.body.employeeId}`);
  check(!/argon2|passwordHash/.test(r.text), 'create response exposes password data');
  ctx.cashierUser = r.body;
});
await step('cashier signs in with Employee ID and is limited to the branch', async () => {
  const r = await login(ctx.cashierUser.employeeId.toLowerCase(), ctx.cashierPassword);
  expectStatus(r, 200, 'cashier login');
  ctx.cashier = r.token;
  const me = await api('GET', '/auth/me', { token: ctx.cashier });
  eq(me.body.user.role, 'CASHIER', 'cashier role');
  eq(me.body.outlets.length, 1, 'cashier bound to one outlet');
  eq(me.body.outlets[0].id, ctx.branch, 'cashier outlet');
});
await step('signing in again rotates the session and kills the cookie the browser had (no fixation)', async () => {
  const r = await login(ctx.cashierUser.username, ctx.cashierPassword, { token: ctx.cashier });
  expectStatus(r, 200, 'login by username');
  check(r.token && r.token !== ctx.cashier, 'token was not rotated');
  expectStatus(await api('GET', '/auth/me', { token: ctx.cashier }), 401, 'old cookie after re-login');
  ctx.cashier = r.token;
});

console.log('\nOutlet isolation (cashier)');
await step('cashier is refused owner-only and other-outlet actions', async () => {
  const checks = [
    ['GET', '/users'],
    ['GET', '/audit-logs'],
    ['POST', '/production-batches', { outletId: ctx.main, productItemId: randomUUID(), producedQuantity: 1 }],
    ['GET', `/inventory/balances?outletId=${ctx.main}`],
    ['GET', `/reports/daily?outletId=${ctx.main}`],
    ['POST', '/expenses', { outletId: ctx.main, category: 'OTHER', amount: 100, description: 'x' }],
  ];
  for (const [m, p, body] of checks) {
    const r = await api(m, p, { token: ctx.cashier, body });
    check(r.status === 403, `${m} ${p} returned ${r.status}, expected 403`);
  }
});
await step('cashier list endpoints only ever return their outlet', async () => {
  const bal = await api('GET', '/inventory/balances', { token: ctx.cashier });
  check(bal.body.every((b) => b.outletId === ctx.branch && b.itemType === 'PRODUCT'), 'balances leak');
  const sales = await api('GET', '/sales', { token: ctx.cashier });
  check(sales.body.every((s) => s.outletId === ctx.branch), 'sales leak');
});

console.log('\nCatalogue & stock');
await step('owner adds a product (validation enforced)', async () => {
  const cats = await api('GET', '/categories', { token: ctx.owner });
  const bad = await api('POST', '/products', { token: ctx.owner, body: { sku: 'bad sku!', name: '', categoryId: cats.body[0].id, sellingPrice: -5 } });
  expectStatus(bad, 400, 'invalid product');
  const sku = `SMK-${Date.now().toString(36).toUpperCase()}`;
  const r = await api('POST', '/products', { token: ctx.owner, body: { sku, name: `Smoke Muffin ${sku}`, categoryId: cats.body[0].id, sellingPrice: 5000 } });
  expectStatus(r, 201, 'create product');
  ctx.muffin = r.body.id ?? r.body.itemId;
});
const stockOf = async (outletId, itemId) => {
  const r = await api('GET', `/inventory/balances?outletId=${outletId}`, { token: ctx.owner });
  return r.body.find((b) => b.itemId === itemId)?.quantity ?? 0;
};
await step('production consumes ingredients by recipe and adds product stock at Main', async () => {
  const recipes = await api('GET', '/recipes', { token: ctx.owner });
  const rec = await api('GET', `/recipes/${recipes.body[0].id}`, { token: ctx.owner });
  ctx.recipe = rec.body;
  const ing = rec.body.lines[0];
  const beforeIng = await stockOf(ctx.main, ing.ingredientItemId);
  const beforeProd = await stockOf(ctx.main, rec.body.productItemId);
  const r = await api('POST', '/production-batches', { token: ctx.owner, body: { outletId: ctx.main, productItemId: rec.body.productItemId, producedQuantity: rec.body.yieldQuantity } });
  expectStatus(r, 201, 'produce');
  eq(await stockOf(ctx.main, ing.ingredientItemId), beforeIng - ing.quantity, 'ingredient deducted');
  eq(await stockOf(ctx.main, rec.body.productItemId), beforeProd + rec.body.yieldQuantity, 'product added');
  // Transfers and sales below use the product with the most stock at Main.
  const mainStock = (await api('GET', `/inventory/balances?outletId=${ctx.main}&itemType=PRODUCT`, { token: ctx.owner })).body;
  ctx.product = mainStock.filter((b) => b.baseUnit === 'PCS').sort((a, b) => b.quantity - a.quantity)[0].itemId;
  check((await stockOf(ctx.main, ctx.product)) >= 12, 'need at least 12 units of some product at Main');
});
await step('production that would make an ingredient negative is refused and changes nothing', async () => {
  const ing = ctx.recipe.lines[0];
  const before = await stockOf(ctx.main, ing.ingredientItemId);
  // Just enough to need one unit more of the first ingredient than is on hand.
  const produced = Math.ceil(((before + 1) * ctx.recipe.yieldQuantity) / ing.quantity);
  const r = await api('POST', '/production-batches', { token: ctx.owner, body: { outletId: ctx.main, productItemId: ctx.recipe.productItemId, producedQuantity: produced } });
  expectStatus(r, 409, 'oversized batch');
  eq(r.body.error.code, 'INSUFFICIENT_STOCK', 'error code');
  eq(await stockOf(ctx.main, ing.ingredientItemId), before, 'ingredient unchanged');
});
await step('absurd batch size is refused with 400, not a server error', async () => {
  const r = await api('POST', '/production-batches', { token: ctx.owner, body: { outletId: ctx.main, productItemId: ctx.recipe.productItemId, producedQuantity: 9_000_000 } });
  expectStatus(r, 400, 'absurd batch');
});
await step('damaged / expired stock is written off with a reason; cashier cannot add stock', async () => {
  const before = await stockOf(ctx.main, ctx.recipe.productItemId);
  const r = await api('POST', '/inventory/adjustments', { token: ctx.owner, body: { outletId: ctx.main, itemId: ctx.recipe.productItemId, quantityDelta: -1, reason: 'EXPIRED' } });
  expectStatus(r, 201, 'write-off');
  eq(await stockOf(ctx.main, ctx.recipe.productItemId), before - 1, 'stock after write-off');
  const c = await api('POST', '/inventory/adjustments', { token: ctx.cashier, body: { outletId: ctx.branch, itemId: ctx.product, quantityDelta: 50, reason: 'OTHER', note: 'free stock' } });
  expectStatus(c, 403, 'cashier positive adjustment');
});

await step("snapshot today's branch report", async () => {
  const rep = await api('GET', '/reports/daily', { token: ctx.owner });
  ctx.reportBefore = rep.body.outlets.find((o) => o.outlet.id === ctx.branch);
  check(ctx.reportBefore, 'branch missing from report');
});

console.log('\nTransfers');
await step('cashier requests stock from Main (directory lists Main)', async () => {
  const dir = await api('GET', '/outlets/directory', { token: ctx.cashier });
  check(dir.body.some((o) => o.id === ctx.main), 'Main missing from directory');
  const r = await api('POST', '/transfers', { token: ctx.cashier, body: { fromOutletId: ctx.main, toOutletId: ctx.branch, lines: [{ itemId: ctx.product, quantity: 4 }] } });
  expectStatus(r, 201, 'request');
  eq(r.body.status, 'REQUESTED', 'status');
  const cancel = await api('POST', `/transfers/${r.body.id}/cancel`, { token: ctx.cashier, body: { reason: 'Changed my mind' } });
  expectStatus(cancel, 200, 'cancel request');
});
await step('dispatch moves stock out of Main; partial receipt adds only what arrived', async () => {
  const mainBefore = await stockOf(ctx.main, ctx.product);
  const branchBefore = await stockOf(ctx.branch, ctx.product);
  const t = await api('POST', '/transfers', { token: ctx.owner, body: { fromOutletId: ctx.main, toOutletId: ctx.branch, lines: [{ itemId: ctx.product, quantity: 10 }] } });
  ctx.transfer = t.body;
  expectStatus(await api('POST', `/transfers/${t.body.id}/dispatch`, { token: ctx.owner }), 200, 'dispatch');
  eq(await stockOf(ctx.main, ctx.product), mainBefore - 10, 'main after dispatch');
  eq(await stockOf(ctx.branch, ctx.product), branchBefore, 'branch before receipt');
  const ownerRecv = await api('POST', `/transfers/${t.body.id}/receive`, { token: ctx.cashier, body: { lines: [{ lineId: t.body.lines[0].id, quantity: 11 }] } });
  expectStatus(ownerRecv, 409, 'over-receipt');
  const r = await api('POST', `/transfers/${t.body.id}/receive`, { token: ctx.cashier, body: { note: '3 crushed', lines: [{ lineId: t.body.lines[0].id, quantity: 7 }] } });
  expectStatus(r, 200, 'receive');
  eq(r.body.status, 'PARTIALLY_RECEIVED', 'status');
  eq(await stockOf(ctx.branch, ctx.product), branchBefore + 7, 'branch after receipt');
});
await step('owner closes short; remainder written off and reconciliation stays consistent', async () => {
  const r = await api('POST', `/transfers/${ctx.transfer.id}/close-short`, { token: ctx.owner, body: { reason: 'Damaged in transit' } });
  expectStatus(r, 200, 'close-short');
  eq(r.body.status, 'CLOSED_SHORT', 'status');
  const rec = await api('GET', '/inventory/reconciliation', { token: ctx.owner });
  eq(rec.body.consistent, true, 'ledger consistent');
});

console.log('\nSales');
await step('cash sale with change; stock reduced at the branch only', async () => {
  const mainBefore = await stockOf(ctx.main, ctx.product);
  const before = await stockOf(ctx.branch, ctx.product);
  const products = await api('GET', `/products?outletId=${ctx.branch}`, { token: ctx.cashier });
  const p = products.body.find((x) => x.id === ctx.product);
  const total = p.sellingPrice * 2;
  ctx.clientRef = `smoke-${randomUUID()}`;
  const r = await api('POST', '/sales', { token: ctx.cashier, body: { outletId: ctx.branch, clientRef: ctx.clientRef, items: [{ productItemId: ctx.product, quantity: 2 }], payments: [{ method: 'CASH', amount: total + 1000 }] } });
  expectStatus(r, 201, 'sale');
  eq(r.body.grandTotal, total, 'grand total');
  eq(r.body.changeDue, 1000, 'change');
  check(/^B-/.test(r.body.billNo), 'bill number');
  ctx.sale1 = r.body;
  eq(await stockOf(ctx.branch, ctx.product), before - 2, 'branch stock');
  eq(await stockOf(ctx.main, ctx.product), mainBefore, 'main stock untouched');
});
await step('retry after a dropped connection does not double-charge (idempotent clientRef)', async () => {
  const before = await stockOf(ctx.branch, ctx.product);
  const r = await api('POST', '/sales', { token: ctx.cashier, body: { outletId: ctx.branch, clientRef: ctx.clientRef, items: [{ productItemId: ctx.product, quantity: 2 }], payments: [{ method: 'CASH', amount: ctx.sale1.grandTotal + 1000 }] } });
  check(r.status === 200 || r.status === 201, `retry status ${r.status}`);
  eq(r.body.id, ctx.sale1.id, 'same sale returned');
  eq(r.body.replayed, true, 'replayed flag');
  eq(await stockOf(ctx.branch, ctx.product), before, 'stock not deducted twice');
});
await step('card payment cannot exceed the total; exact card sale succeeds', async () => {
  const total = ctx.sale1.grandTotal / 2;
  const over = await api('POST', '/sales', { token: ctx.cashier, body: { outletId: ctx.branch, items: [{ productItemId: ctx.product, quantity: 1 }], payments: [{ method: 'CARD', amount: total + 1, reference: 'APPROVAL-0' }] } });
  expectStatus(over, 400, 'card over total');
  const ok = await api('POST', '/sales', { token: ctx.cashier, body: { outletId: ctx.branch, items: [{ productItemId: ctx.product, quantity: 1 }], payments: [{ method: 'CARD', amount: total, reference: 'APPROVAL-1' }] } });
  expectStatus(ok, 201, 'card sale');
  ctx.sale2 = ok.body;
});
await step('selling more than in stock fails and leaves nothing behind', async () => {
  const before = await stockOf(ctx.branch, ctx.product);
  const salesBefore = (await api('GET', '/sales?limit=200', { token: ctx.owner })).body.length;
  const r = await api('POST', '/sales', { token: ctx.cashier, body: { outletId: ctx.branch, items: [{ productItemId: ctx.product, quantity: before + 1 }], payments: [{ method: 'CASH', amount: 99_999_999 }] } });
  expectStatus(r, 409, 'oversell');
  eq(await stockOf(ctx.branch, ctx.product), before, 'stock unchanged');
  eq((await api('GET', '/sales?limit=200', { token: ctx.owner })).body.length, salesBefore, 'no partial sale stored');
});
await step('cashier cannot void; owner voids with reason, stock returns, bill kept as VOIDED', async () => {
  expectStatus(await api('POST', `/sales/${ctx.sale2.id}/void`, { token: ctx.cashier, body: { reason: 'Customer returned' } }), 403, 'cashier void');
  const before = await stockOf(ctx.branch, ctx.product);
  const r = await api('POST', `/sales/${ctx.sale2.id}/void`, { token: ctx.owner, body: { reason: 'Customer returned item' } });
  expectStatus(r, 200, 'owner void');
  eq(r.body.status, 'VOIDED', 'status');
  eq(await stockOf(ctx.branch, ctx.product), before + 1, 'stock returned');
  const g = await api('GET', `/sales/${ctx.sale2.id}`, { token: ctx.owner });
  eq(g.body.status, 'VOIDED', 'still on record');
});
await step('receipt data available for reprint', async () => {
  const r = await api('GET', `/sales/${ctx.sale1.id}`, { token: ctx.cashier });
  expectStatus(r, 200, 'receipt');
  check(r.body.lines.length === 1 && r.body.payments.length >= 1 && r.body.outlet.name, 'receipt incomplete');
});

console.log('\nExpenses & reports');
await step('expense recorded at branch; future dates refused', async () => {
  const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  expectStatus(await api('POST', '/expenses', { token: ctx.cashier, body: { outletId: ctx.branch, category: 'OTHER', amount: 100, description: 'x', expenseDate: future } }), 400, 'future expense');
  const r = await api('POST', '/expenses', { token: ctx.cashier, body: { outletId: ctx.branch, category: 'PACKAGING', amount: 25_000, description: 'Smoke test boxes' } });
  expectStatus(r, 201, 'expense');
});
await step('daily report moves by exactly the sales, voids and expenses just recorded', async () => {
  const rep = await api('GET', '/reports/daily', { token: ctx.owner });
  expectStatus(rep, 200, 'report');
  const after = rep.body.outlets.find((o) => o.outlet.id === ctx.branch);
  const before = ctx.reportBefore;
  eq(after.sales.netSales - before.sales.netSales, ctx.sale1.grandTotal, 'net sales delta (cash sale counted, voided card sale not)');
  eq(after.sales.billCount - before.sales.billCount, 1, 'bill count delta');
  eq(after.sales.voidedCount - before.sales.voidedCount, 1, 'voided count delta');
  eq(after.expenses.total - before.expenses.total, 25_000, 'expense delta');
  eq(after.netAfterExpenses, after.sales.netSales - after.expenses.total, 'net after expenses');
  eq(after.transfers.received.quantity - before.transfers.received.quantity, 7, 'received quantity delta');
  eq(rep.body.consolidated.netSales, rep.body.outlets.reduce((t, o) => t + o.sales.netSales, 0), 'consolidated = sum of outlets');
  eq(rep.body.consolidated.expenses, rep.body.outlets.reduce((t, o) => t + o.expenses.total, 0), 'consolidated expenses');
});
await step('cashier daily summary is limited to their outlet', async () => {
  const rep = await api('GET', '/reports/daily', { token: ctx.cashier });
  expectStatus(rep, 200, 'cashier report');
  eq(rep.body.outlets.length, 1, 'outlets in cashier report');
  eq(rep.body.outlets[0].outlet.id, ctx.branch, 'cashier report outlet');
});

console.log('\nSessions & revocation');
await step('owner sees and revokes the cashier session; the cookie stops working', async () => {
  const list = await api('GET', '/auth/sessions', { token: ctx.owner });
  const s = list.body.find((x) => x.userId === ctx.cashierUser.id);
  check(s, 'cashier session not listed');
  expectStatus(await api('POST', `/auth/sessions/${s.id}/revoke`, { token: ctx.owner }), 200, 'revoke');
  expectStatus(await api('GET', '/auth/me', { token: ctx.cashier }), 401, 'revoked cookie');
});
await step('owner resets the cashier password: old password fails, new one works', async () => {
  const t = (await login(ctx.cashierUser.employeeId, ctx.cashierPassword)).token;
  const fresh = newPassword();
  expectStatus(await api('POST', `/users/${ctx.cashierUser.id}/password`, { token: ctx.owner, body: { password: fresh } }), 200, 'reset');
  expectStatus(await api('GET', '/auth/me', { token: t }), 401, 'session after reset');
  expectStatus(await login(ctx.cashierUser.employeeId, ctx.cashierPassword), 401, 'old password');
  expectStatus(await login(ctx.cashierUser.employeeId, fresh), 200, 'new password');
  ctx.cashierPassword = fresh;
});
await step('a deactivated cashier cannot sign in', async () => {
  expectStatus(await api('PATCH', `/users/${ctx.cashierUser.id}`, { token: ctx.owner, body: { isActive: false } }), 200, 'deactivate');
  expectStatus(await login(ctx.cashierUser.employeeId, ctx.cashierPassword), 401, 'inactive login');
});
await step('logout ends the session and clears the cookie', async () => {
  const t = (await login(OWNER, PASSWORD)).token;
  const out = await api('POST', '/auth/logout', { token: t });
  expectStatus(out, 200, 'logout');
  check((out.headers.getSetCookie?.() ?? []).some((c) => /^bms_session=;.*Max-Age=0/.test(c)), 'logout did not clear the cookie');
  expectStatus(await api('GET', '/auth/me', { token: t }), 401, 'after logout');
});
await step('the old QR sign-in endpoints are gone', async () => {
  for (const p of ['/auth/qr/challenges', '/auth/devices/enroll', '/auth/terminals']) expectStatus(await api('POST', p, { token: ctx.owner, body: {} }), 404, p);
});
await step('audit log recorded the sensitive actions', async () => {
  const log = await api('GET', '/audit-logs?limit=200', { token: ctx.owner });
  const actions = new Set(log.body.map((a) => a.action));
  for (const a of ['LOGIN', 'LOGIN_FAILED', 'LOGOUT', 'USER_CREATED', 'PASSWORD_RESET', 'SALE_VOIDED', 'TRANSFER_DISPATCHED', 'SESSION_REVOKED']) check(actions.has(a), `missing audit action ${a}`);
});

if (process.env.SKIP_RATE_LIMIT !== '1') {
  console.log('\nBrute-force protection');
  await step('repeated failed logins are throttled (HTTP 429)', async () => {
    let throttled = false;
    for (let i = 0; i < 25 && !throttled; i++) {
      const r = await login(`bf-${i}-${Date.now()}`, 'wrong-password-1');
      throttled = r.status === 429;
    }
    check(throttled, 'no 429 after 25 failed attempts from one IP');
  });
}

/* ------------------------------------------------------------------ summary */
const failed = results.filter((r) => !r.ok);
const byRoute = new Map();
for (const t of timings) byRoute.set(t.route, [...(byRoute.get(t.route) ?? []), t.ms]);
const all = timings.map((t) => t.ms).sort((a, b) => a - b);
const pct = (p) => all[Math.min(all.length - 1, Math.floor((p / 100) * all.length))];
const slow = [...byRoute.entries()].map(([route, ms]) => ({ route, n: ms.length, max: Math.max(...ms) })).sort((a, b) => b.max - a.max).slice(0, 5);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. ${timings.length} requests: p50 ${pct(50).toFixed(0)} ms, p95 ${pct(95).toFixed(0)} ms, max ${all[all.length - 1].toFixed(0)} ms.`);
console.log('Slowest routes:');
for (const s of slow) console.log(`  ${s.max.toFixed(0).padStart(6)} ms  ${s.route} (${s.n}×)`);
if (failed.length) {
  console.log('\nFailures:');
  for (const f of failed) console.log(`  - ${f.name}: ${f.error}`);
  process.exit(1);
}
