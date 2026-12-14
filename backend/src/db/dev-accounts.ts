/*
 * Local development accounts: owner / owner and cashier / cashier, stored as plain text.
 *
 * Only usable when AUTH_DEV_PLAINTEXT=true, which the configuration refuses in production.
 *
 *   npm run dev:accounts      create the two accounts if missing AND reset their passwords to
 *                             owner / cashier (unlocks and re-activates them)
 *
 * At server start in that mode the accounts are only created when missing: a password someone
 * changed is never overwritten by a restart. Existing business data is never touched, and the
 * accounts are never duplicated (matched by username).
 */
import { and, asc, eq, isNull, like } from 'drizzle-orm';
import { loadDotEnv } from '../load-env';
import { loadConfig } from '../config';
import { Passwords, passwordsFor } from '../common/passwords';
import { connectDatabase, type Database } from './client';
import { outlets, sessions, userOutlets, users } from './schema';
import { seedStarterData } from './seed-data';

export const DEV_ACCOUNTS = [
  { username: 'owner', password: 'owner', role: 'OWNER' as const, fullName: 'Bakery Owner', preferredId: 'EMP001' },
  { username: 'cashier', password: 'cashier', role: 'CASHIER' as const, fullName: 'Branch Cashier', preferredId: 'EMP002' },
];

export interface DevAccountsResult {
  seeded: boolean;
  created: string[];
  reset: string[];
  skipped: string[];
}

async function freeEmployeeId(db: Database, preferred: string) {
  const taken = new Set((await db.select({ e: users.employeeId }).from(users).where(like(users.employeeId, 'EMP%'))).map((r) => r.e));
  if (!taken.has(preferred)) return preferred;
  for (let n = 1; n < 100000; n++) {
    const candidate = `EMP${String(n).padStart(3, '0')}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('No free employee ID');
}

export async function ensureDevAccounts(db: Database, passwords: Passwords, opts: { reset: boolean }): Promise<DevAccountsResult> {
  if (passwords.mode !== 'dev-plaintext') throw new Error('Development accounts need AUTH_DEV_PLAINTEXT=true (never in production).');
  const result: DevAccountsResult = { seeded: false, created: [], reset: [], skipped: [] };

  const anyUser = await db.select({ id: users.id }).from(users).limit(1);
  if (!anyUser.length) {
    await seedStarterData(db, { ownerPassword: 'owner', cashierPassword: 'cashier', passwords });
    return { ...result, seeded: true, created: DEV_ACCOUNTS.map((a) => a.username) };
  }

  for (const acct of DEV_ACCOUNTS) {
    const [existing] = await db.select().from(users).where(eq(users.username, acct.username));
    if (existing) {
      if (existing.role !== acct.role) {
        // Someone already uses this username for another role: leave that account alone.
        result.skipped.push(acct.username);
        continue;
      }
      if (opts.reset) {
        await db.transaction(async (tx) => {
          await tx
            .update(users)
            .set({ passwordHash: await passwords.encode(acct.password), failedLoginCount: 0, lockedUntil: null, isActive: true, updatedAt: new Date() })
            .where(eq(users.id, existing.id));
          await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, existing.id), isNull(sessions.revokedAt)));
        });
        result.reset.push(acct.username);
      }
      continue;
    }
    await db.transaction(async (tx) => {
      const employeeId = await freeEmployeeId(tx, acct.preferredId);
      const [u] = await tx
        .insert(users)
        .values({ employeeId, username: acct.username, fullName: acct.fullName, role: acct.role, passwordHash: await passwords.encode(acct.password) })
        .returning();
      if (acct.role === 'CASHIER') {
        const [branch] = await tx
          .select({ id: outlets.id })
          .from(outlets)
          .where(and(eq(outlets.type, 'SECONDARY'), eq(outlets.isActive, true)))
          .orderBy(asc(outlets.code))
          .limit(1);
        if (branch) await tx.insert(userOutlets).values({ userId: u.id, outletId: branch.id });
      }
    });
    result.created.push(acct.username);
  }
  return result;
}

export function describeDevAccounts(r: DevAccountsResult) {
  const parts: string[] = [];
  if (r.seeded) parts.push('empty database: starter outlets, catalogue and accounts created');
  if (r.created.length) parts.push(`created ${r.created.join(', ')}`);
  if (r.reset.length) parts.push(`password reset for ${r.reset.join(', ')}`);
  if (r.skipped.length) parts.push(`skipped ${r.skipped.join(', ')} (username used by another role)`);
  return parts.length ? parts.join('; ') : 'accounts already present';
}

async function main() {
  loadDotEnv();
  const config = loadConfig();
  if (!config.authDevPlaintext) throw new Error('Set AUTH_DEV_PLAINTEXT=true in backend/.env first (local development only).');
  const handle = await connectDatabase(config.databaseUrl, { ssl: config.databaseSsl });
  try {
    await handle.migrate();
    const r = await ensureDevAccounts(handle.db, passwordsFor(config), { reset: true });
    console.log(`Development accounts: ${describeDevAccounts(r)}.`);
    console.log('Sign in with username "owner" or "cashier"; the password is the same as the username.');
  } finally {
    await handle.close();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
