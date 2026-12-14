import { Logger } from '@nestjs/common';
import { count, like } from 'drizzle-orm';
import type { AppConfig } from '../config';
import type { Passwords } from '../common/passwords';
import type { DatabaseHandle } from './client';
import { users } from './schema';
import { seedStarterData } from './seed-data';
import { strongEnough } from './reset-owner';
import { describeDevAccounts, ensureDevAccounts } from './dev-accounts';

/**
 * Work done once before the server accepts requests. Never deletes or resets business data:
 * migrations are additive, the seed only runs on a database with no users at all, and dev
 * accounts are only created when missing.
 */
export async function prepareDatabase(handle: DatabaseHandle, config: AppConfig, passwords: Passwords, env: NodeJS.ProcessEnv = process.env) {
  const log = new Logger('Database');
  if (handle.driver === 'pglite' || config.migrateOnStart) {
    await handle.migrate();
    log.log('Migrations are up to date.');
  }

  const [{ n }] = await handle.db.select({ n: count() }).from(users);
  if (n === 0 && config.seedOnStart) {
    const ownerPassword = env.SEED_OWNER_PASSWORD ?? '';
    const cashierPassword = env.SEED_CASHIER_PASSWORD ?? '';
    if (!strongEnough(ownerPassword) || !strongEnough(cashierPassword)) {
      throw new Error(
        'SEED_ON_START=true on an empty database needs SEED_OWNER_PASSWORD and SEED_CASHIER_PASSWORD (each at least 10 characters with letters and numbers).',
      );
    }
    await seedStarterData(handle.db, { ownerPassword, cashierPassword, passwords });
    log.log('Empty database: starter outlets, catalogue and accounts created (owner EMP001 / owner, cashier EMP002 / cashier). Passwords come from SEED_*_PASSWORD.');
  }

  if (config.authDevPlaintext) {
    const r = await ensureDevAccounts(handle.db, passwords, { reset: false });
    log.warn(`AUTH_DEV_PLAINTEXT is on: passwords are stored as PLAIN TEXT (local development only). Dev accounts: ${describeDevAccounts(r)}.`);
  } else {
    const [{ plain }] = await handle.db.select({ plain: count() }).from(users).where(like(users.passwordHash, 'plain:%'));
    if (plain > 0) log.warn(`${plain} account(s) have a development plain-text password and cannot sign in. Reset them with the owner's Users screen or npm run owner:reset-password.`);
  }
}
