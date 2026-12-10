#!/usr/bin/env node
/*
 * Concurrency + light load probe against a RUNNING server (staging / fresh database only).
 *  1. Fires (stock + EXTRA) simultaneous one-unit sales of one product: exactly `stock` must
 *     succeed, the rest must be refused with 409, stock must end at 0 and the ledger stay consistent.
 *  2. Sends READS requests at CONCURRENCY to the busiest read endpoints and reports latency.
 *
 *   SMOKE_ALLOW_WRITES=1 BASE_URL=... OWNER_PASSWORD=... node scripts/load-probe.mjs
 */
const BASE = (process.env.BASE_URL ?? 'http://127.0.0.1:3100').replace(/\/$/, '');
const EXTRA = Number(process.env.EXTRA ?? 15);
const READS = Number(process.env.READS ?? 400);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 25);
if (process.env.SMOKE_ALLOW_WRITES !== '1' || !process.env.OWNER_PASSWORD) {
  console.error('Set SMOKE_ALLOW_WRITES=1 and OWNER_PASSWORD (staging / fresh database only).');
  process.exit(2);
}
const api = async (method, p, { token, body } = {}) => {
  const t0 = performance.now();
  const r = await fetch(`${BASE}/api${p}`, { method, headers: { ...(token ? { cookie: `bms_session=${token}` } : {}), ...(method !== 'GET' ? { 'x-requested-with': 'XMLHttpRequest' } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, setCookie: r.headers.getSetCookie().join('\n'), body: await r.json().catch(() => null), ms: performance.now() - t0 };
};
// The session is an HttpOnly cookie; keep its value from Set-Cookie like a browser would.
const token = (await api('POST', '/auth/login', { body: { identifier: process.env.OWNER_ID ?? 'EMP001', password: process.env.OWNER_PASSWORD } })).setCookie.match(/bms_session=([^;]+)/)?.[1];
if (!token) throw new Error('owner sign-in failed');
const me = (await api('GET', '/auth/me', { token })).body;
const main = me.outlets.find((o) => o.type === 'MAIN').id;
let failed = false;

/* 1. race for the last units */
const balances = (await api('GET', `/inventory/balances?outletId=${main}&itemType=PRODUCT`, { token })).body;
const target = balances.filter((b) => b.quantity > 0 && b.quantity <= 60).sort((a, b) => b.quantity - a.quantity)[0];
if (!target) throw new Error('need a product with 1..60 units at Main');
const products = (await api('GET', `/products?outletId=${main}`, { token })).body;
const price = products.find((p) => p.id === target.itemId).sellingPrice;
const n = target.quantity + EXTRA;
console.log(`Race: ${n} simultaneous sales of 1 × ${target.name} with ${target.quantity} in stock`);
const t0 = performance.now();
const results = await Promise.all(
  Array.from({ length: n }, () => api('POST', '/sales', { token, body: { outletId: main, items: [{ productItemId: target.itemId, quantity: 1 }], payments: [{ method: 'CASH', amount: price }] } })),
);
const ok = results.filter((r) => r.status === 201).length;
const refused = results.filter((r) => r.status === 409 && r.body?.error?.code === 'INSUFFICIENT_STOCK').length;
const other = results.filter((r) => r.status !== 201 && !(r.status === 409 && r.body?.error?.code === 'INSUFFICIENT_STOCK'));
const after = (await api('GET', `/inventory/balances?outletId=${main}&itemType=PRODUCT`, { token })).body.find((b) => b.itemId === target.itemId).quantity;
const rec = (await api('GET', '/inventory/reconciliation', { token })).body;
console.log(`  ${ok} sold, ${refused} refused (insufficient stock), ${other.length} other; stock now ${after}; ledger consistent: ${rec.consistent}; ${(performance.now() - t0).toFixed(0)} ms total`);
if (ok !== target.quantity || refused !== EXTRA || other.length || after !== 0 || !rec.consistent) {
  failed = true;
  console.log('  ✗ FAILED', other.slice(0, 3).map((r) => `${r.status} ${JSON.stringify(r.body)}`));
} else console.log('  ✓ no oversell, no lost sale, ledger intact');

/* 2. read load */
const routes = [`/products?outletId=${main}`, `/inventory/balances`, `/reports/daily`, `/sales?limit=50`, `/reports/sales-trend?days=7`, `/transfers`];
const lat = [];
let errors = 0;
let next = 0;
const tl = performance.now();
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < READS) {
    const route = routes[next++ % routes.length];
    const r = await api('GET', route, { token });
    if (r.status !== 200) errors++;
    lat.push(r.ms);
  }
}));
lat.sort((a, b) => a - b);
const q = (p) => lat[Math.min(lat.length - 1, Math.floor(p * lat.length))].toFixed(0);
const secs = (performance.now() - tl) / 1000;
console.log(`Reads: ${READS} requests at concurrency ${CONCURRENCY}: ${(READS / secs).toFixed(0)} req/s, p50 ${q(0.5)} ms, p95 ${q(0.95)} ms, p99 ${q(0.99)} ms, errors ${errors}`);
if (errors) failed = true;
process.exit(failed ? 1 : 0);
