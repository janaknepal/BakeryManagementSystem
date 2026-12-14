/*
 * Emergency owner password reset, run ON THE SERVER (access to the server is the proof of authority):
 *
 *   npm run owner:reset-password -- <employee-id or username>
 *
 * Prints a new random password once (or uses NEW_PASSWORD from the environment), clears the
 * lockout, signs that owner out everywhere and writes an audit entry. Requires DATABASE_URL.
 */
import { randomBytes } from 'node:crypto';
import { and, eq, isNull, or } from 'drizzle-orm';
import { loadDotEnv } from '../load-env';
import { connectDatabase, type Database } from './client';
import { sessions, users } from './schema';
import { Passwords, passwordsFor } from '../common/passwords';
import { loadConfig } from '../config';
import { audit } from '../common/audit';

export const strongEnough = (p: string) => p.length >= 10 && /[A-Za-z]/.test(p) && /\d/.test(p);

export async function resetOwnerPassword(db: Database, identifier: string, password: string, passwords = new Passwords()) {
  if (!strongEnough(password)) throw new Error('Password must be at least 10 characters with letters and numbers.');
  const id = identifier.trim();
  const [u] = await db.select().from(users).where(or(eq(users.employeeId, id.toUpperCase()), eq(users.username, id.toLowerCase())));
  if (!u || u.role !== 'OWNER') throw new Error(`No owner account "${identifier}".`);
  const passwordHash = await passwords.encode(password);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash, failedLoginCount: 0, lockedUntil: null, isActive: true, updatedAt: new Date() }).where(eq(users.id, u.id));
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, u.id), isNull(sessions.revokedAt)));
    await audit(tx, null, { action: 'PASSWORD_RESET_CLI', entityType: 'user', entityId: u.id, after: { via: 'server command line' } });
  });
  return u.id;
}

async function main() {
  loadDotEnv();
  const username = process.argv[2];
  if (!username) throw new Error('Usage: npm run owner:reset-password -- <employee-id or username>');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const generated = !process.env.NEW_PASSWORD;
  const password = process.env.NEW_PASSWORD || `Bk-${randomBytes(9).toString('base64url')}7`;
  const config = loadConfig();
  const handle = await connectDatabase(config.databaseUrl, { ssl: config.databaseSsl });
  try {
    await resetOwnerPassword(handle.db, username, password, passwordsFor(config));
  } finally {
    await handle.close();
  }
  console.log(`Password reset for "${username}". All of their sessions were signed out.`);
  if (generated) console.log(`New password (shown once - sign in and change it): ${password}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
