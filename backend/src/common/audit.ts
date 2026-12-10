import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import { auditLogs, notifications, users } from '../db/schema';
import type { Actor } from './actor';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | number | null;
  outletId?: string | null;
  before?: unknown;
  after?: unknown;
}

/** Writes an audit record. Call with the transaction so the record commits or rolls back with the change. */
export async function audit(exec: Database, actor: Pick<Actor, 'userId' | 'ip'> | null, entry: AuditEntry): Promise<void> {
  await exec.insert(auditLogs).values({
    actorUserId: actor?.userId ?? null,
    outletId: entry.outletId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId == null ? null : String(entry.entityId),
    before: (entry.before ?? null) as never,
    after: (entry.after ?? null) as never,
    ipAddress: actor?.ip ?? null,
  });
}

export type NotificationLevel = 'INFO' | 'WARNING' | 'CRITICAL';

export async function notifyUser(exec: Database, userId: string, level: NotificationLevel, title: string, body: string) {
  await exec.insert(notifications).values({ userId, level, title, body });
}

/** Notifies every active owner. */
export async function notifyOwners(exec: Database, level: NotificationLevel, title: string, body: string) {
  const owners = await exec
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'OWNER'), eq(users.isActive, true)));
  if (owners.length) await exec.insert(notifications).values(owners.map((o) => ({ userId: o.id, level, title, body })));
}
