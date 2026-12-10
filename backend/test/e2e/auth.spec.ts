import { eq } from 'drizzle-orm';
import { loadConfig } from '../../src/config';
import { notifications, sessions, users } from '../../src/db/schema';
import { CASHIER_PASSWORD, Harness, OWNER_PASSWORD } from '../helpers/harness';

describe('Authentication (Employee ID / username + password)', () => {
  let h: Harness;
  let owner: string;

  beforeAll(async () => {
    h = await Harness.start();
    owner = await h.ownerToken();
  });
  afterAll(() => h.stop());
  beforeEach(() => h.resetRateLimits());

  const GENERIC = 'Invalid Employee ID/username or password.';

  describe('sign-in', () => {
    it('owner signs in with Employee ID (any case) and gets an HttpOnly session cookie, not a token in the body', async () => {
      const r = await h.login('emp001', OWNER_PASSWORD);
      expect(r.status).toBe(200);
      expect(r.body.user).toEqual({ id: h.seed.ownerId, employeeId: 'EMP001', username: 'owner', fullName: 'Bakery Owner', role: 'OWNER' });
      expect(Object.keys(r.body).sort()).toEqual(['expiresAt', 'user']);
      expect(JSON.stringify(r.body)).not.toContain(r.token!);
      expect(r.cookie).toMatch(/^bms_session=[A-Za-z0-9_-]{43}; /);
      expect(r.cookie).toContain('HttpOnly');
      expect(r.cookie).toContain('SameSite=Strict');
      expect(r.cookie).toContain('Path=/api');
      expect(r.cookie).toMatch(/Max-Age=43(19\d|200)(;|$)/); // 12 h
      expect(r.cookie).not.toContain('Secure'); // test env; on in production (see config test)

      const me = await h.api('GET', '/auth/me', { token: r.token });
      expect(me.status).toBe(200);
      expect(me.body.user.employeeId).toBe('EMP001');
      expect(me.body.outlets).toHaveLength(2);
    });

    it('owner can also sign in with username', async () => {
      expect((await h.login('OWNER', OWNER_PASSWORD)).status).toBe(200);
    });

    it('cashier signs in with Employee ID and is limited to the assigned branch', async () => {
      const r = await h.login('EMP002', CASHIER_PASSWORD);
      expect(r.status).toBe(200);
      expect(r.body.user.role).toBe('CASHIER');
      const me = await h.api('GET', '/auth/me', { token: r.token });
      expect(me.body.user.role).toBe('CASHIER');
      expect(me.body.outlets.map((o: { id: string }) => o.id)).toEqual([h.seed.outlets.branch]);
    });

    it('cashier can also sign in with username', async () => {
      expect((await h.login('cashier1', CASHIER_PASSWORD)).status).toBe(200);
    });

    it('wrong password, unknown user, inactive and password-less accounts all get the same message and no cookie', async () => {
      const wrong = await h.login('EMP002', 'wrong-password-1');
      const unknown = await h.login('EMP999', 'whatever-123');
      const garbage = await h.login("x' or 1=1 --", 'whatever-123');

      const inactive = await h.api('POST', '/users', { token: owner, body: { employeeId: 'EMP-INACT', username: 'inactive.c', fullName: 'Gone', role: 'CASHIER', password: 'Inactive-pass-1', outletIds: [h.seed.outlets.branch] } });
      await h.api('PATCH', `/users/${inactive.body.id}`, { token: owner, body: { isActive: false } });
      const off = await h.login('EMP-INACT', 'Inactive-pass-1');

      const legacy = await h.api('POST', '/users', { token: owner, body: { employeeId: 'EMP-LEGACY', username: 'legacy.c', fullName: 'Legacy', role: 'CASHIER', password: 'Legacy-pass-12', outletIds: [h.seed.outlets.branch] } });
      await h.db.update(users).set({ passwordHash: null }).where(eq(users.id, legacy.body.id)); // like a migrated QR-era cashier
      const noPassword = await h.login('EMP-LEGACY', 'Legacy-pass-12');

      for (const r of [wrong, unknown, garbage, off, noPassword]) {
        expect(r.status).toBe(401);
        expect(r.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: GENERIC });
        expect(r.token).toBeUndefined();
      }
    });

    it('validates input', async () => {
      const r = await h.login('', '');
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
      expect((await h.api('POST', '/auth/login', { body: { username: 'owner', password: OWNER_PASSWORD } })).status).toBe(400);
    });

    it('stores every password only as an argon2id hash', async () => {
      for (const id of [h.seed.ownerId, h.seed.cashierId]) {
        const [u] = await h.db.select().from(users).where(eq(users.id, id));
        expect(u.passwordHash).toMatch(/^\$argon2id\$/);
        expect(u.passwordHash).not.toContain(OWNER_PASSWORD);
        expect(u.passwordHash).not.toContain(CASHIER_PASSWORD);
      }
    });

    it('locks any account after 5 wrong passwords and notifies the user', async () => {
      const c = await h.api('POST', '/users', { token: owner, body: { username: 'lock.me', fullName: 'Lock Me', role: 'CASHIER', password: 'Lockme-pass-1', outletIds: [h.seed.outlets.branch] } });
      for (let i = 0; i < 5; i++) {
        h.resetRateLimits();
        await h.login('lock.me', 'bad-password-1');
      }
      const r = await h.login(c.body.employeeId, 'Lockme-pass-1'); // right password, still locked
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('ACCOUNT_LOCKED');
      expect(r.token).toBeUndefined();
      const notes = await h.db.select().from(notifications).where(eq(notifications.userId, c.body.id));
      expect(notes.some((n) => n.title === 'Account locked')).toBe(true);

      // owner's password reset unlocks it
      await h.api('POST', `/users/${c.body.id}/password`, { token: owner, body: { password: 'Unlocked-pass-2' } });
      expect((await h.login('lock.me', 'Unlocked-pass-2')).status).toBe(200);
    });

    it('rate-limits repeated login attempts (429)', async () => {
      const results = [];
      for (let i = 0; i < 12; i++) results.push((await h.login('ratelimited', 'x-123456789')).status);
      expect(results).toContain(429);
    });

    it('a cashier whose outlet is closed cannot sign in', async () => {
      const o = await h.api('POST', '/outlets', { token: owner, body: { code: 'SO9', name: 'Pop-up', type: 'SECONDARY' } });
      await h.api('POST', '/users', { token: owner, body: { employeeId: 'EMP-POP', username: 'pop.c', fullName: 'Pop', role: 'CASHIER', password: 'Popup-pass-12', outletIds: [o.body.id] } });
      expect((await h.login('EMP-POP', 'Popup-pass-12')).status).toBe(200);
      await h.api('PATCH', `/outlets/${o.body.id}`, { token: owner, body: { isActive: false } });
      const r = await h.login('EMP-POP', 'Popup-pass-12');
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('NO_OUTLET_ASSIGNED');
    });
  });

  describe('session cookie security', () => {
    it('state-changing requests without the anti-CSRF header are refused, even with a valid cookie', async () => {
      const login = await h.api('POST', '/auth/login', { body: { identifier: 'EMP001', password: OWNER_PASSWORD }, csrf: false });
      expect(login.status).toBe(403);
      expect(login.body.error.code).toBe('CSRF_CHECK_FAILED');
      const sale = await h.api('POST', '/sales', { token: owner, body: {}, csrf: false });
      expect(sale.status).toBe(403);
      expect(sale.body.error.code).toBe('CSRF_CHECK_FAILED');
      expect((await h.api('POST', '/auth/logout', { token: owner, csrf: false })).status).toBe(403);
      expect((await h.api('GET', '/auth/me', { token: owner })).status).toBe(200); // still signed in
    });

    it('only the cookie authenticates: a bearer header is ignored', async () => {
      const t = (await h.login('EMP001', OWNER_PASSWORD)).token!;
      expect((await h.api('GET', '/auth/me', { headers: { authorization: `Bearer ${t}` } })).status).toBe(401);
    });

    it('every sign-in issues a new token and revokes the session cookie the browser already had (no fixation)', async () => {
      const first = (await h.login('EMP002', CASHIER_PASSWORD)).token!;
      const second = await h.login('EMP002', CASHIER_PASSWORD, { priorToken: first });
      expect(second.token).toBeDefined();
      expect(second.token).not.toBe(first);
      expect((await h.api('GET', '/auth/me', { token: first })).status).toBe(401);
      expect((await h.api('GET', '/auth/me', { token: second.token })).status).toBe(200);

      // a token planted by an attacker is never adopted as the new session
      const planted = 'A'.repeat(43);
      const third = await h.login('EMP002', CASHIER_PASSWORD, { priorToken: planted });
      expect(third.token).not.toBe(planted);
      expect((await h.api('GET', '/auth/me', { token: planted })).status).toBe(401);
    });

    it('logout ends the session server-side and clears the cookie', async () => {
      const t = (await h.login('EMP002', CASHIER_PASSWORD)).token!;
      const r = await h.api('POST', '/auth/logout', { token: t });
      expect(r.status).toBe(200);
      expect(r.setCookie.join()).toMatch(/bms_session=; .*Max-Age=0/);
      expect((await h.api('GET', '/auth/me', { token: t })).status).toBe(401);
      // replaying the old cookie after logout does not work, and logging out again is harmless
      expect((await h.api('POST', '/auth/logout', { token: t })).status).toBe(200);
      expect((await h.api('POST', '/auth/logout')).status).toBe(200);
    });

    it('rejects missing and invalid cookies', async () => {
      expect((await h.api('GET', '/auth/me')).status).toBe(401);
      expect((await h.api('GET', '/auth/me', { token: 'not-a-real-token' })).status).toBe(401);
      expect((await h.api('GET', '/auth/me', { token: 'B'.repeat(43) })).status).toBe(401);
    });

    it('idle sessions expire after 15 minutes', async () => {
      const t = (await h.login('EMP001', OWNER_PASSWORD)).token!;
      const me = await h.api('GET', '/auth/me', { token: t });
      await h.db.update(sessions).set({ lastSeenAt: new Date(Date.now() - 16 * 60_000) }).where(eq(sessions.id, me.body.sessionId));
      const r = await h.api('GET', '/auth/me', { token: t });
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('SESSION_EXPIRED');
    });

    it('sessions end at their absolute expiry even when active', async () => {
      const t = (await h.login('EMP002', CASHIER_PASSWORD)).token!;
      const me = await h.api('GET', '/auth/me', { token: t });
      await h.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.id, me.body.sessionId));
      expect((await h.api('GET', '/auth/me', { token: t })).body.error.code).toBe('SESSION_EXPIRED');
    });

    it('the cookie is marked Secure in production', () => {
      const base = { DATABASE_URL: 'x' } as NodeJS.ProcessEnv;
      expect(loadConfig({ ...base, NODE_ENV: 'production' }).cookieSecure).toBe(true);
      expect(loadConfig({ ...base, NODE_ENV: 'development' }).cookieSecure).toBe(false);
      expect(loadConfig({ ...base, NODE_ENV: 'production', SESSION_COOKIE_SECURE: 'false' }).cookieSecure).toBe(false);
    });

    it('no response exposes password hashes or lockout counters', async () => {
      const bodies = [
        (await h.login('EMP001', OWNER_PASSWORD)).body,
        (await h.api('GET', '/auth/me', { token: owner })).body,
        (await h.api('GET', '/users', { token: owner })).body,
        (await h.api('GET', '/auth/sessions', { token: owner })).body,
      ];
      for (const b of bodies) expect(JSON.stringify(b)).not.toMatch(/argon2|passwordHash|password_hash|failedLoginCount|tokenHash/);
      const list = (await h.api('GET', '/users', { token: owner })).body;
      expect(list.find((u: { employeeId: string }) => u.employeeId === 'EMP002')).toMatchObject({ username: 'cashier1', role: 'CASHIER', hasPassword: true });
    });

    it('the QR sign-in endpoints no longer exist', async () => {
      for (const [m, u] of [['POST', '/auth/qr/challenges'], ['POST', '/auth/qr/decide'], ['POST', '/auth/devices/enroll'], ['GET', '/auth/devices'], ['GET', '/auth/terminals']] as const) {
        expect([u, (await h.api(m, u, { token: owner, body: m === 'POST' ? {} : undefined })).status]).toEqual([u, 404]);
      }
    });
  });

  describe('session management', () => {
    it('owner can revoke a cashier session', async () => {
      const cashier = await h.cashierToken();
      const me = await h.api('GET', '/auth/me', { token: cashier });
      expect((await h.api('POST', `/auth/sessions/${me.body.sessionId}/revoke`, { token: owner })).status).toBe(200);
      expect((await h.api('GET', '/auth/me', { token: cashier })).status).toBe(401);
    });

    it('deactivating a user ends their sessions and blocks sign-in', async () => {
      const cashier = await h.cashierToken();
      await h.api('PATCH', `/users/${h.seed.cashierId}`, { token: owner, body: { isActive: false } });
      expect((await h.api('GET', '/auth/me', { token: cashier })).status).toBe(401);
      expect((await h.login('EMP002', CASHIER_PASSWORD)).status).toBe(401);
      await h.api('PATCH', `/users/${h.seed.cashierId}`, { token: owner, body: { isActive: true } });
      expect((await h.login('EMP002', CASHIER_PASSWORD)).status).toBe(200);
    });

    it('owner resetting a cashier password signs the cashier out everywhere', async () => {
      const cashier = await h.cashierToken();
      expect((await h.api('POST', `/users/${h.seed.cashierId}/password`, { token: owner, body: { password: 'Brand-new-pass-1' } })).status).toBe(200);
      expect((await h.api('GET', '/auth/me', { token: cashier })).status).toBe(401);
      expect((await h.login('EMP002', CASHIER_PASSWORD)).status).toBe(401);
      expect((await h.login('EMP002', 'Brand-new-pass-1')).status).toBe(200);
      await h.api('POST', `/users/${h.seed.cashierId}/password`, { token: owner, body: { password: CASHIER_PASSWORD } });
    });

    it('a cashier cannot revoke someone else’s session or change passwords', async () => {
      const cashier = await h.cashierToken();
      const ownerMe = await h.api('GET', '/auth/me', { token: owner });
      expect((await h.api('POST', `/auth/sessions/${ownerMe.body.sessionId}/revoke`, { token: cashier })).status).toBe(403);
      expect((await h.api('POST', `/users/${h.seed.cashierId}/password`, { token: cashier, body: { password: 'Selfmade-pass-1' } })).status).toBe(403);
      const own = await h.api('GET', '/auth/sessions', { token: cashier });
      expect(own.body.every((s: { userId: string }) => s.userId === h.seed.cashierId)).toBe(true);
    });
  });

  describe('account management (owner)', () => {
    it('creating a cashier needs a strong password; the next Employee ID is assigned automatically', async () => {
      const base = { username: 'new.cashier', fullName: 'New Cashier', role: 'CASHIER', outletIds: [h.seed.outlets.branch] };
      expect((await h.api('POST', '/users', { token: owner, body: base })).status).toBe(400);
      expect((await h.api('POST', '/users', { token: owner, body: { ...base, password: 'short' } })).status).toBe(400);
      const ok = await h.api('POST', '/users', { token: owner, body: { ...base, password: 'Newcashier-pass-1' } });
      expect(ok.status).toBe(201);
      expect(ok.body.employeeId).toMatch(/^EMP\d{3}$/);
      expect(ok.body.employeeId).not.toMatch(/^EMP00[12]$/);
      expect(ok.body).not.toHaveProperty('passwordHash');
      expect((await h.login(ok.body.employeeId, 'Newcashier-pass-1')).status).toBe(200);
    });

    it('Employee IDs are unique, well-formed and cannot collide with usernames', async () => {
      const body = (employeeId: string, username: string) => ({ employeeId, username, fullName: 'X', role: 'CASHIER', password: 'Unique-pass-123', outletIds: [h.seed.outlets.branch] });
      expect((await h.api('POST', '/users', { token: owner, body: body('emp002', 'someone.new') })).status).toBe(409);
      expect((await h.api('POST', '/users', { token: owner, body: body('EMP777', 'emp001') })).status).toBe(409);
      expect((await h.api('POST', '/users', { token: owner, body: body('OWNER', 'another.new') })).status).toBe(409);
      expect((await h.api('POST', '/users', { token: owner, body: body('E!', 'bad.id') })).status).toBe(400);
      const ok = await h.api('POST', '/users', { token: owner, body: body('emp-777', 'seven') });
      expect(ok.body.employeeId).toBe('EMP-777');
      // renaming the Employee ID works and the old one stops working
      expect((await h.api('PATCH', `/users/${ok.body.id}`, { token: owner, body: { employeeId: 'EMP-778' } })).status).toBe(200);
      expect((await h.login('EMP-777', 'Unique-pass-123')).status).toBe(401);
      expect((await h.login('EMP-778', 'Unique-pass-123')).status).toBe(200);
      expect((await h.api('PATCH', `/users/${ok.body.id}`, { token: owner, body: { employeeId: 'EMP001' } })).status).toBe(409);
    });
  });
});
