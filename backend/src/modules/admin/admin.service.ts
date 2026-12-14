import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { DB, type Database } from '../../db/client';
import { auditLogs, notifications, outlets, sessions, userOutlets, users } from '../../db/schema';
import { Actor } from '../../common/actor';
import { audit } from '../../common/audit';
import { PASSWORDS, Passwords } from '../../common/passwords';
import { badRequest, conflict, notFound } from '../../common/errors';

export interface CreateUserInput {
  employeeId?: string;
  username: string;
  fullName: string;
  role: 'OWNER' | 'CASHIER';
  password: string;
  outletIds: string[];
}

/** What the API may show about an account. Never the password hash or failed-attempt counters. */
const publicUser = {
  id: users.id,
  employeeId: users.employeeId,
  username: users.username,
  fullName: users.fullName,
  role: users.role,
  isActive: users.isActive,
  hasPassword: sql<boolean>`(${users.passwordHash} is not null)`,
  lockedUntil: users.lockedUntil,
  createdAt: users.createdAt,
};

@Injectable()
export class AdminService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PASSWORDS) private readonly passwords: Passwords,
  ) {}

  /* ---------------- outlets */

  listOutlets(actor: Actor) {
    const q = this.db.select().from(outlets);
    return (actor.outletIds === null ? q : q.where(inArray(outlets.id, actor.outletIds))).orderBy(outlets.code);
  }

  /** Minimal list of active outlets (no contact details) so a branch can address a transfer request. */
  outletDirectory() {
    return this.db
      .select({ id: outlets.id, code: outlets.code, name: outlets.name, type: outlets.type })
      .from(outlets)
      .where(eq(outlets.isActive, true))
      .orderBy(outlets.code);
  }

  async createOutlet(actor: Actor, input: { code: string; name: string; type: 'MAIN' | 'SECONDARY'; address?: string; phone?: string }) {
    return this.db.transaction(async (tx) => {
      const [o] = await tx.insert(outlets).values(input).returning();
      await audit(tx, actor, { action: 'OUTLET_CREATED', entityType: 'outlet', entityId: o.id, after: o });
      return o;
    });
  }

  async updateOutlet(actor: Actor, id: string, input: Partial<{ name: string; address: string; phone: string; isActive: boolean }>) {
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(outlets).where(eq(outlets.id, id));
      if (!before) throw notFound('Outlet');
      const [after] = await tx.update(outlets).set({ ...input, updatedAt: new Date() }).where(eq(outlets.id, id)).returning();
      await audit(tx, actor, { action: 'OUTLET_UPDATED', entityType: 'outlet', entityId: id, before, after });
      return after;
    });
  }

  /* ---------------- users */

  async listUsers() {
    const rows = await this.db.select(publicUser).from(users).orderBy(users.role, users.username);
    const links = await this.db.select().from(userOutlets);
    return rows.map((u) => ({ ...u, outletIds: links.filter((l) => l.userId === u.id).map((l) => l.outletId) }));
  }

  async createUser(actor: Actor, input: CreateUserInput) {
    if (input.role === 'CASHIER' && input.outletIds.length === 0) throw badRequest('Assign the cashier to at least one outlet.');
    const username = input.username.toLowerCase();
    const passwordHash = await this.passwords.encode(input.password);
    return this.db.transaction(async (tx) => {
      const employeeId = input.employeeId?.toUpperCase() ?? (await this.nextEmployeeId(tx));
      await this.assertLoginIdsFree(tx, employeeId, username);
      const [u] = await tx
        .insert(users)
        .values({ employeeId, username, fullName: input.fullName, role: input.role, passwordHash })
        .returning(publicUser);
      if (input.outletIds.length) {
        await tx.insert(userOutlets).values(input.outletIds.map((outletId) => ({ userId: u.id, outletId })));
      }
      await audit(tx, actor, { action: 'USER_CREATED', entityType: 'user', entityId: u.id, after: { ...u, outletIds: input.outletIds } });
      return { ...u, outletIds: input.outletIds };
    });
  }

  /** Next free number in the EMPnnn series. */
  private async nextEmployeeId(exec: Database): Promise<string> {
    const [row] = await exec
      .select({ n: sql<number>`coalesce(max(substring(${users.employeeId} from '^EMP([0-9]+)$')::int), 0)` })
      .from(users);
    return `EMP${String(Number(row?.n ?? 0) + 1).padStart(3, '0')}`;
  }

  /**
   * Sign-in accepts either identifier, so an Employee ID must not equal another user's
   * username (case-insensitively) and vice versa.
   */
  private async assertLoginIdsFree(exec: Database, employeeId: string | undefined, username: string | undefined, exceptUserId?: string) {
    const conds = [];
    if (employeeId) conds.push(sql`upper(${users.employeeId}) = ${employeeId.toUpperCase()} or ${users.username} = ${employeeId.toLowerCase()}`);
    if (username) conds.push(sql`upper(${users.employeeId}) = ${username.toUpperCase()} or ${users.username} = ${username.toLowerCase()}`);
    if (!conds.length) return;
    const clash = await exec
      .select({ id: users.id })
      .from(users)
      .where(and(sql`(${sql.join(conds, sql` or `)})`, exceptUserId ? ne(users.id, exceptUserId) : undefined))
      .limit(1);
    if (clash.length) throw conflict('DUPLICATE', 'That Employee ID or username is already used by another account.');
  }

  async updateUser(actor: Actor, id: string, input: { employeeId?: string; fullName?: string; isActive?: boolean; outletIds?: string[] }) {
    if (id === actor.userId && input.isActive === false) throw badRequest('You cannot deactivate your own account.');
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select(publicUser).from(users).where(eq(users.id, id));
      if (!before) throw notFound('User');
      if (input.employeeId) await this.assertLoginIdsFree(tx, input.employeeId, undefined, id);
      const [after] = await tx
        .update(users)
        .set({ employeeId: input.employeeId?.toUpperCase(), fullName: input.fullName, isActive: input.isActive, updatedAt: new Date() })
        .where(eq(users.id, id))
        .returning(publicUser);
      if (input.outletIds) {
        if (before.role === 'CASHIER' && input.outletIds.length === 0) throw badRequest('A cashier needs at least one outlet.');
        await tx.delete(userOutlets).where(eq(userOutlets.userId, id));
        if (input.outletIds.length) await tx.insert(userOutlets).values(input.outletIds.map((outletId) => ({ userId: id, outletId })));
      }
      // Deactivating a user or changing their outlets ends their current sessions.
      if (input.isActive === false || input.outletIds) {
        await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)));
      }
      await audit(tx, actor, { action: 'USER_UPDATED', entityType: 'user', entityId: id, before, after: { ...after, outletIds: input.outletIds } });
      return after;
    });
  }

  async resetPassword(actor: Actor, id: string, password: string) {
    const [u] = await this.db.select().from(users).where(eq(users.id, id));
    if (!u) throw notFound('User');
    const passwordHash = await this.passwords.encode(password);
    await this.db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash, failedLoginCount: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(users.id, id));
      // Sign the user out everywhere - except the session making the change when owners change their own password.
      const keep = actor.userId === id ? ne(sessions.id, actor.sessionId) : undefined;
      await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt), keep));
      await audit(tx, actor, { action: 'PASSWORD_RESET', entityType: 'user', entityId: id });
    });
  }

  /* ---------------- audit log & notifications */

  listAudit(filter: { entityType?: string; entityId?: string; limit: number; offset: number }) {
    const conds = [];
    if (filter.entityType) conds.push(eq(auditLogs.entityType, filter.entityType));
    if (filter.entityId) conds.push(eq(auditLogs.entityId, filter.entityId));
    return this.db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        outletId: auditLogs.outletId,
        actorUserId: auditLogs.actorUserId,
        actorName: users.fullName,
        before: auditLogs.before,
        after: auditLogs.after,
        ipAddress: auditLogs.ipAddress,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorUserId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(auditLogs.id))
      .limit(filter.limit)
      .offset(filter.offset);
  }

  async listNotifications(actor: Actor, unreadOnly: boolean) {
    const where = unreadOnly
      ? and(eq(notifications.userId, actor.userId), isNull(notifications.readAt))
      : eq(notifications.userId, actor.userId);
    const rows = await this.db.select().from(notifications).where(where).orderBy(desc(notifications.createdAt)).limit(50);
    const [{ unread }] = await this.db
      .select({ unread: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, actor.userId), isNull(notifications.readAt)));
    return { unread, items: rows };
  }

  async markNotificationsRead(actor: Actor, ids?: string[]) {
    const base = and(eq(notifications.userId, actor.userId), isNull(notifications.readAt));
    await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(ids?.length ? and(base, inArray(notifications.id, ids)) : base);
  }
}
