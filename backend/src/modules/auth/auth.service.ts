import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config';
import { DB, type Database } from '../../db/client';
import { outlets, sessions, userOutlets, users } from '../../db/schema';
import { Actor, assertOwner } from '../../common/actor';
import { audit, notifyUser } from '../../common/audit';
import { dummyVerify, hashToken, newToken } from '../../common/crypto';
import { PASSWORDS, Passwords } from '../../common/passwords';
import { badRequest, forbidden, notFound, unauthorized } from '../../common/errors';
import { RateLimiter } from '../../common/rate-limiter';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

export interface NewSession {
  userId: string;
  outletId?: string | null;
  ip?: string;
}

const LOGIN_ID_RE = /^[A-Za-z0-9._-]{1,50}$/;

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PASSWORDS) private readonly passwords: Passwords,
    private readonly limiter: RateLimiter,
  ) {}

  /**
   * Sign-in for owners and cashiers with Employee ID (or username) + password.
   * Every failure returns the same message so the response never reveals whether an account exists.
   * `priorToken` is any session cookie the browser already held: it is revoked so a planted
   * session can never be carried across a sign-in (session fixation).
   */
  async login(identifierRaw: string, password: string, ip = 'unknown', priorToken?: string | null) {
    const identifier = identifierRaw.trim();
    this.limiter.hit(`login:ip:${ip}`, 20, 60_000);
    this.limiter.hit(`login:user:${identifier.toLowerCase()}`, 10, 60_000);

    if (priorToken) await this.revokeByToken(priorToken);

    const invalid = unauthorized('Invalid Employee ID/username or password.', 'INVALID_CREDENTIALS');
    const user = LOGIN_ID_RE.test(identifier) ? await this.findLoginUser(identifier) : undefined;
    if (!user || !user.passwordHash || !user.isActive) {
      await dummyVerify(password);
      await audit(this.db, null, {
        action: 'LOGIN_FAILED',
        entityType: 'user',
        entityId: user?.id ?? null,
        after: { identifier: identifier.slice(0, 50), ip, reason: !user ? 'unknown_user' : !user.isActive ? 'inactive' : 'no_password' },
      });
      throw invalid;
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await dummyVerify(password);
      throw forbidden(`Account locked after repeated failed attempts. Try again after ${user.lockedUntil.toISOString()}.`, 'ACCOUNT_LOCKED');
    }

    if (!(await this.passwords.verify(user.passwordHash, password))) {
      const failed = user.failedLoginCount + 1;
      const lock = failed >= MAX_FAILED_LOGINS;
      await this.db
        .update(users)
        .set({
          failedLoginCount: lock ? 0 : failed,
          lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil,
        })
        .where(eq(users.id, user.id));
      await audit(this.db, { userId: user.id, ip }, { action: lock ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED', entityType: 'user', entityId: user.id });
      await notifyUser(
        this.db,
        user.id,
        lock ? 'CRITICAL' : 'WARNING',
        lock ? 'Account locked' : 'Failed sign-in attempt',
        lock
          ? `Your account was locked for ${LOCK_MINUTES} minutes after ${MAX_FAILED_LOGINS} wrong passwords (from ${ip}).`
          : `A wrong password was entered for your account from ${ip}.`,
      );
      throw invalid;
    }

    // Cashiers work only at the outlets the owner assigned to them.
    let outletId: string | null = null;
    if (user.role === 'CASHIER') {
      const assigned = await this.cashierOutletIds(user.id);
      if (assigned.length === 0) {
        throw forbidden('Your account is not assigned to an active outlet. Ask the owner to assign one.', 'NO_OUTLET_ASSIGNED');
      }
      outletId = assigned[0];
    }

    return this.db.transaction(async (tx) => {
      await tx.update(users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(users.id, user.id));
      const session = await this.createSession(tx, { userId: user.id, outletId, ip });
      await audit(tx, { userId: user.id, ip }, { action: 'LOGIN', entityType: 'session', entityId: session.sessionId, outletId });
      return { ...session, user: { id: user.id, employeeId: user.employeeId, username: user.username, fullName: user.fullName, role: user.role } };
    });
  }

  async changeOwnPassword(actor: Actor, currentPassword: string, newPassword: string) {
    this.limiter.hit(`password-change:${actor.userId}`, 5, 60_000);
    const [user] = await this.db.select().from(users).where(eq(users.id, actor.userId));
    if (!user?.passwordHash || !(await this.passwords.verify(user.passwordHash, currentPassword))) {
      await audit(this.db, actor, { action: 'PASSWORD_CHANGE_FAILED', entityType: 'user', entityId: actor.userId });
      throw unauthorized('Your current password is not correct.', 'INVALID_CREDENTIALS');
    }
    if (currentPassword === newPassword) throw badRequest('Choose a password different from the current one.');
    const passwordHash = await this.passwords.encode(newPassword);
    await this.db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash, failedLoginCount: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(users.id, actor.userId));
      await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, actor.userId), isNull(sessions.revokedAt), ne(sessions.id, actor.sessionId)));
      await audit(tx, actor, { action: 'PASSWORD_CHANGED', entityType: 'user', entityId: actor.userId });
    });
  }

  /** Looks a user up by Employee ID (case-insensitive) or username. An Employee ID match wins. */
  private async findLoginUser(identifier: string) {
    const rows = await this.db
      .select()
      .from(users)
      .where(or(eq(users.employeeId, identifier.toUpperCase()), eq(users.username, identifier.toLowerCase())))
      .limit(2);
    return rows.find((u) => u.employeeId === identifier.toUpperCase()) ?? rows[0];
  }

  /** Active outlets assigned to a cashier, main outlet last so a branch cashier lands on the branch. */
  private async cashierOutletIds(userId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: outlets.id })
      .from(userOutlets)
      .innerJoin(outlets, eq(outlets.id, userOutlets.outletId))
      .where(and(eq(userOutlets.userId, userId), eq(outlets.isActive, true)))
      .orderBy(desc(outlets.type), outlets.code);
    return rows.map((r) => r.id);
  }

  async createSession(exec: Database, s: NewSession) {
    const token = newToken();
    const expiresAt = new Date(Date.now() + this.config.sessionMaxHours * 3_600_000);
    const [row] = await exec
      .insert(sessions)
      .values({ userId: s.userId, tokenHash: hashToken(token), outletId: s.outletId ?? null, ipAddress: s.ip ?? null, expiresAt })
      .returning({ id: sessions.id });
    return { token, sessionId: row.id, expiresAt };
  }

  /** Revokes the session a token belongs to (used at sign-in, and at sign-out when the session is already invalid). */
  async revokeByToken(token: string) {
    if (!token || token.length > 200) return;
    await this.db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt)));
  }

  /** Resolves a session token to an Actor, enforcing expiry, idle timeout, revocation and user status. */
  async validateSession(token: string, ip?: string): Promise<Actor> {
    if (!token || token.length > 200) throw unauthorized();
    const [row] = await this.db
      .select({
        s: sessions,
        u: { id: users.id, username: users.username, fullName: users.fullName, role: users.role, isActive: users.isActive },
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.tokenHash, hashToken(token)))
      .limit(1);

    const expired = unauthorized('Your session has ended. Please sign in again.', 'SESSION_EXPIRED');
    const now = Date.now();
    if (!row || row.s.revokedAt || row.s.expiresAt.getTime() <= now || !row.u.isActive) throw expired;
    if (now - row.s.lastSeenAt.getTime() > this.config.sessionIdleMinutes * 60_000) {
      await this.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, row.s.id));
      throw expired;
    }
    let outletIds: string[] | null = null;
    if (row.u.role === 'CASHIER') {
      outletIds = await this.cashierOutletIds(row.u.id);
      if (outletIds.length === 0) throw expired; // no outlet left to work at
    }
    if (now - row.s.lastSeenAt.getTime() > 30_000) {
      await this.db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, row.s.id));
    }
    return {
      userId: row.u.id,
      username: row.u.username,
      fullName: row.u.fullName,
      role: row.u.role,
      sessionId: row.s.id,
      outletIds,
      ip,
    };
  }

  async me(actor: Actor) {
    const outletRows =
      actor.outletIds === null
        ? await this.db.select().from(outlets).where(eq(outlets.isActive, true)).orderBy(outlets.code)
        : await this.db.select().from(outlets).where(inArray(outlets.id, actor.outletIds)).orderBy(desc(outlets.type), outlets.code);
    const [u] = await this.db.select({ employeeId: users.employeeId }).from(users).where(eq(users.id, actor.userId));
    return {
      user: { id: actor.userId, employeeId: u?.employeeId ?? null, username: actor.username, fullName: actor.fullName, role: actor.role },
      sessionId: actor.sessionId,
      outlets: outletRows.map((o) => ({ id: o.id, code: o.code, name: o.name, type: o.type })),
    };
  }

  /** Ends the session the cookie belongs to. Safe to call with an expired or unknown token. */
  async logoutByToken(token: string, ip?: string) {
    if (!token || token.length > 200) return;
    const [s] = await this.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id, userId: sessions.userId });
    if (s) await audit(this.db, { userId: s.userId, ip }, { action: 'LOGOUT', entityType: 'session', entityId: s.id });
  }

  /** Owner: all active sessions. Cashier: own active sessions. */
  async listSessions(actor: Actor) {
    const where = and(isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()));
    return this.db
      .select({
        id: sessions.id,
        userId: sessions.userId,
        username: users.username,
        fullName: users.fullName,
        role: users.role,
        outletId: sessions.outletId,
        ipAddress: sessions.ipAddress,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(actor.role === 'OWNER' ? where : and(where, eq(sessions.userId, actor.userId)))
      .orderBy(desc(sessions.lastSeenAt));
  }

  async revokeSession(actor: Actor, sessionId: string) {
    const [s] = await this.db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!s) throw notFound('Session');
    if (actor.role !== 'OWNER' && s.userId !== actor.userId) throw forbidden();
    await this.db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
    await audit(this.db, actor, { action: 'SESSION_REVOKED', entityType: 'session', entityId: sessionId, after: { userId: s.userId } });
    if (s.userId !== actor.userId) {
      await notifyUser(this.db, s.userId, 'WARNING', 'Signed out by owner', 'Your session was ended by the owner.');
    }
  }

  async revokeAllForUser(exec: Database, actor: Actor, userId: string) {
    assertOwner(actor);
    await exec.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  }

  /** True if the user is allowed to work at the outlet (owners: always). */
  async userCanUseOutlet(userId: string, role: string, outletId: string): Promise<boolean> {
    if (role === 'OWNER') return true;
    const [row] = await this.db
      .select({ userId: userOutlets.userId })
      .from(userOutlets)
      .where(and(eq(userOutlets.userId, userId), eq(userOutlets.outletId, outletId)))
      .limit(1);
    return !!row;
  }
}
