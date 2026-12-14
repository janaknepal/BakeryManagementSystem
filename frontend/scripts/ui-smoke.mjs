#!/usr/bin/env node
/*
 * Drives the real web app in headless Chrome/Edge (Chrome DevTools Protocol, no extra packages)
 * against a RUNNING server: the sign-in form (validation, wrong password, show/hide, HttpOnly
 * cookie), every owner page, a POS sale, mobile layout, a cashier signing in with Employee ID +
 * password, cashier restrictions and session revocation. Saves screenshots, fails on page errors.
 *
 * Writes data (a sale, a smoke-test cashier). Staging / fresh database only. OWNER_ID defaults to EMP001:
 *   SMOKE_ALLOW_WRITES=1 BASE_URL=http://127.0.0.1:3100 OWNER_PASSWORD=... \
 *   CHROME="C:/Program Files/Google/Chrome/Application/chrome.exe" OUT_DIR=./ui-shots node scripts/ui-smoke.mjs
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const BASE = (process.env.BASE_URL ?? 'http://127.0.0.1:3100').replace(/\/$/, '');
const PASSWORD = process.env.OWNER_PASSWORD;
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = path.resolve(process.env.OUT_DIR ?? './ui-shots');
const PORT = 9333 + Math.floor(Math.random() * 200);
const OWNER_ID = process.env.OWNER_ID ?? 'EMP001';
if (process.env.SMOKE_ALLOW_WRITES !== '1' || !PASSWORD) {
  console.error('Set SMOKE_ALLOW_WRITES=1 and OWNER_PASSWORD (staging / fresh database only).');
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ browser */
const profile = mkdtempSync(path.join(tmpdir(), 'bms-ui-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1366,900', 'about:blank'], { stdio: 'ignore' });
let version;
for (let i = 0; i < 50 && !version; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch { await sleep(200); }
}
if (!version) throw new Error('Browser did not start');
const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pending = new Map();
const listeners = [];
const pageErrors = [];
const responses = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') pageErrors.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (msg.method === 'Network.responseReceived') {
    const { response, requestId } = msg.params;
    if (response.status >= 500) pageErrors.push(`HTTP ${response.status} ${response.url}`);
    responses.set(requestId, response.url);
  }
  for (const l of listeners) l(msg);
};
const cdp = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
await cdp('Runtime.enable');
await cdp('Page.enable');
await cdp('Network.enable');

async function evaluate(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
async function waitFor(expression, what, timeout = 10_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (await evaluate(expression)) return; } catch { /* page navigating */ }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function goto(p) {
  await cdp('Page.navigate', { url: `${BASE}${p}` });
  await sleep(300);
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('#root > *')`, `page ${p}`);
}
async function shot(name) {
  const r = await cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(r.data, 'base64'));
}
const js = (s) => JSON.stringify(s);
const typeInto = (label, value) => evaluate(`(() => {
  const l = [...document.querySelectorAll('label')].find((x) => x.textContent.trim() === ${js(label)});
  const el = l && document.getElementById(l.htmlFor);
  if (!el) throw new Error('no field ' + ${js(label)});
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, ${js(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
const clickButton = (text) => evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find((x) => !x.disabled && x.textContent.replace(/\\s+/g, ' ').trim().startsWith(${js(text)}));
  if (!b) throw new Error('no enabled button ' + ${js(text)});
  b.click();
  return true;
})()`);
const visibleErrors = () => evaluate(`[...document.querySelectorAll('.alert-critical')].map((e) => e.textContent.trim()).filter(Boolean)`);

/* ------------------------------------------------------------------ runner */
const results = [];
async function step(name, fn) {
  const before = pageErrors.length;
  try {
    await fn();
    const newErrors = pageErrors.slice(before);
    if (newErrors.length) throw new Error(newErrors.join(' | '));
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}
const api = async (method, p, { token, body, headers = {} } = {}) => {
  const h = { ...headers, ...(token ? { cookie: `bms_session=${token}` } : {}), ...(method !== 'GET' ? { 'x-requested-with': 'XMLHttpRequest' } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
  const r = await fetch(`${BASE}/api${p}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, setCookie: r.headers.getSetCookie().join('\n'), body: await r.json().catch(() => null) };
};

console.log(`UI smoke test against ${BASE} (screenshots in ${OUT})\n`);

const pageText = () => evaluate('document.body.innerText');

await step('login form: validation messages, wrong password, show/hide password', async () => {
  await goto('/login');
  await waitFor(`!!document.querySelector('h1') && document.querySelector('h1').textContent.includes('Bakery Manager')`, 'login page');
  await shot('01-login');
  await clickButton('Sign in');
  await waitFor(`document.body.innerText.includes('Enter your Employee ID or username.') && document.body.innerText.includes('Enter your password.')`, 'validation messages');
  await shot('01b-login-validation');
  await typeInto('Employee ID or username', OWNER_ID);
  await typeInto('Password', 'definitely-wrong-1');
  await clickButton('Show');
  const shown = await evaluate(`document.querySelector('input[name=password]').type`);
  if (shown !== 'text') throw new Error('show password did not reveal the field');
  await clickButton('Hide');
  await clickButton('Sign in');
  await waitFor(`[...document.querySelectorAll('.alert-critical')].some((e) => e.textContent.includes('Invalid Employee ID/username or password.'))`, 'invalid credentials message');
  if ((await evaluate(`document.querySelector('input[name=password]').value`)) !== '') throw new Error('password not cleared after failure');
  await shot('01c-login-invalid');
});

await step('owner signs in with Employee ID; session cookie is HttpOnly (invisible to scripts)', async () => {
  await typeInto('Employee ID or username', OWNER_ID);
  await typeInto('Password', PASSWORD);
  await clickButton('Sign in');
  await waitFor(`location.pathname === '/' && document.querySelectorAll('.stat').length > 0`, 'dashboard');
  await sleep(1200);
  await shot('02-owner-dashboard');
  const errs = await visibleErrors();
  if (errs.length) throw new Error(`errors on dashboard: ${errs.join('; ')}`);
  const leaked = await evaluate(`document.cookie.includes('bms_session') || Object.keys(sessionStorage).length > 0 || Object.keys(localStorage).some((k) => /session|token/i.test(k))`);
  if (leaked) throw new Error('session token is readable from page scripts or browser storage');
  const { cookies } = await cdp('Network.getCookies', { urls: [`${BASE}/api/auth/me`] });
  const c = cookies.find((x) => x.name === 'bms_session');
  if (!c || !c.httpOnly || c.sameSite !== 'Strict' || c.path !== '/api') throw new Error(`unexpected cookie: ${JSON.stringify(c && { ...c, value: '<redacted>' })}`);
});

const ownerPages = [
  ['/reports', 'Daily report'], ['/pos', null], ['/sales', 'Sales history'], ['/orders', 'Custom cake orders'], ['/customers', null],
  ['/expenses', 'Expenses'], ['/inventory', 'Inventory'], ['/transfers', 'Stock transfers'], ['/production', 'Production'],
  ['/ingredients', 'Ingredients & recipes'], ['/products', 'Products'], ['/admin', 'Settings & security'], ['/sessions', 'Active sessions'],
];
for (const [p, title] of ownerPages) {
  await step(`page ${p} loads with live data and no errors`, async () => {
    await goto(p);
    if (title) await waitFor(`[...document.querySelectorAll('h1')].some((h) => h.textContent.includes(${js(title)}))`, `heading ${title}`);
    await waitFor(`!document.querySelector('[role=status] .spinner, .spinner')`, 'loading to finish', 8000).catch(() => {});
    await sleep(500);
    await shot(`03-owner${p.replace(/\//g, '-')}`);
    const errs = await visibleErrors();
    if (errs.length) throw new Error(`errors on ${p}: ${errs.join('; ')}`);
  });
}

await step('admin tabs (staff, outlets, sessions, audit) render; no QR/phone sections remain', async () => {
  await goto('/admin');
  await waitFor(`document.body.innerText.includes('EMP001')`, 'staff list with Employee IDs');
  if (/Link phone|Phones|Counters/.test(await pageText())) throw new Error('QR/phone admin UI still present');
  await shot('04a-admin-staff');
  for (const tab of ['Outlets', 'Sessions', 'Audit log']) {
    await clickButton(tab);
    await sleep(600);
    const errs = await visibleErrors();
    if (errs.length) throw new Error(`errors on admin ${tab}: ${errs.join('; ')}`);
  }
  await shot('04-admin-audit');
});

await step('owner completes a cash sale at the POS and gets a receipt', async () => {
  await goto('/pos');
  await waitFor(`!!document.querySelector('.product-tile:not([disabled])')`, 'product tiles');
  await evaluate(`document.querySelector('.product-tile:not([disabled])').click(), true`);
  await evaluate(`document.querySelector('.product-tile:not([disabled])').click(), true`);
  await shot('05-pos-cart');
  await clickButton('Charge');
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Complete sale'))`, 'payment dialog');
  await shot('06-pos-payment');
  await clickButton('Complete sale');
  await waitFor(`/B-[A-Z0-9]+-\\d{4}-\\d{6}/.test(document.body.innerText)`, 'receipt with bill number');
  await shot('07-pos-receipt');
});

await step('eSewa payment needs the transaction ID before the sale can complete', async () => {
  await goto('/pos');
  await waitFor(`!!document.querySelector('.product-tile:not([disabled])')`, 'product tiles');
  await evaluate(`document.querySelector('.product-tile:not([disabled])').click(), true`);
  await clickButton('Charge');
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Complete sale'))`, 'payment dialog');
  await clickButton('📱 eSewa');
  await waitFor(`[...document.querySelectorAll('label')].some((l) => l.textContent.trim() === 'Transaction ID / reference')`, 'reference field');
  const disabled = await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Complete sale')).disabled`);
  if (!disabled) throw new Error('Complete sale was enabled without a transaction ID');
  await typeInto('Transaction ID / reference', 'ESW-UI-0001');
  await shot('07b-pos-esewa');
  await clickButton('Complete sale');
  await waitFor(`document.body.innerText.includes('eSewa (ESW-UI-0001)')`, 'receipt showing eSewa and the reference');
});

await step('mobile layout: no horizontal overflow on dashboard, POS and transfers', async () => {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  for (const p of ['/', '/pos', '/transfers']) {
    await goto(p);
    await sleep(900);
    const overflow = await evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
    await shot(`08-mobile${p === '/' ? '-dashboard' : p.replace(/\//g, '-')}`);
    if (overflow > 2) throw new Error(`${p} overflows horizontally by ${overflow}px`);
  }
  await cdp('Emulation.clearDeviceMetricsOverride');
});

/* ------------------------------------------------------------------ cashier sign-in in the browser */
let ownerToken;
let cashier;
await step('owner signs out; a cashier signs in with Employee ID + password and lands on the POS', async () => {
  const r = await api('POST', '/auth/login', { body: { identifier: OWNER_ID, password: PASSWORD } });
  ownerToken = r.setCookie.match(/bms_session=([^;]+)/)?.[1];
  const me = (await api('GET', '/auth/me', { token: ownerToken })).body;
  const branch = me.outlets.find((o) => o.type === 'SECONDARY').id;
  const password = `Ui-${randomBytes(8).toString('base64url')}7`;
  const created = await api('POST', '/users', { token: ownerToken, body: { username: `ui.c${Date.now().toString(36)}`, fullName: 'UI Test Cashier', role: 'CASHIER', password, outletIds: [branch] } });
  if (created.status !== 201) throw new Error(`create cashier failed: ${JSON.stringify(created.body)}`);
  cashier = { ...created.body, password };

  await goto('/');
  await evaluate(`document.querySelector('button[aria-haspopup=menu]').click(), true`);
  await clickButton('Sign out');
  await waitFor(`location.pathname === '/login'`, 'login after sign-out');
  await goto('/reports'); // a protected page after sign-out goes back to the login page
  await waitFor(`location.pathname === '/login'`, 'protected page redirects to login');

  await typeInto('Employee ID or username', cashier.employeeId.toLowerCase());
  await typeInto('Password', cashier.password);
  await clickButton('Sign in');
  await waitFor(`location.pathname === '/pos' && !!document.querySelector('.product-tile')`, 'cashier POS after sign-in', 10_000);
  await sleep(800);
  await shot('10-cashier-pos');
});

await step('cashier navigation hides owner pages and owner URLs redirect to the POS', async () => {
  const nav = await evaluate(`[...document.querySelectorAll('.nav a')].map((a) => a.getAttribute('href'))`);
  for (const hidden of ['/admin', '/production', '/ingredients']) if (nav.includes(hidden)) throw new Error(`cashier nav shows ${hidden}`);
  for (const p of ['/admin', '/production']) {
    await goto(p);
    await waitFor(`location.pathname === '/pos'`, `redirect from ${p}`);
  }
  await goto('/inventory');
  await sleep(800);
  await shot('11-cashier-inventory');
  const errs = await visibleErrors();
  if (errs.length) throw new Error(errs.join('; '));
});

await step('revoking the cashier session sends the browser back to the sign-in page', async () => {
  const sessions = (await api('GET', '/auth/sessions', { token: ownerToken })).body;
  const s = sessions.find((x) => x.userId === cashier.id);
  if (!s) throw new Error('cashier session not listed');
  await api('POST', `/auth/sessions/${s.id}/revoke`, { token: ownerToken });
  await goto('/sales');
  await waitFor(`location.pathname === '/login'`, 'redirect after revocation', 10_000);
  await shot('12-after-revoke');
});

await step('login page fits a phone screen without horizontal scrolling', async () => {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
  await goto('/login');
  await sleep(400);
  const overflow = await evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
  await shot('13-login-mobile');
  if (overflow > 2) throw new Error(`login overflows by ${overflow}px`);
  await cdp('Emulation.clearDeviceMetricsOverride');
});

ws.close();
chrome.kill();
await sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch { /* browser may still hold files */ }
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} UI checks passed.`);
if (failed.length) process.exit(1);
