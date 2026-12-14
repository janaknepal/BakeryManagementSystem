/* Creates starter data in an empty database. Usage: npm run db:seed */
import { randomBytes } from 'node:crypto';
import { connectDatabase } from './client';
import { loadConfig } from '../config';
import { loadDotEnv } from '../load-env';
import { ownerExists, seedStarterData } from './seed-data';
import { passwordsFor } from '../common/passwords';

async function main() {
  loadDotEnv();
  const config = loadConfig();
  const handle = await connectDatabase(config.databaseUrl, { ssl: config.databaseSsl });
  try {
    await handle.migrate();
    if (await ownerExists(handle.db)) {
      console.log('An owner account already exists. Nothing to seed.');
      return;
    }
    const gen = () => `Bk-${randomBytes(9).toString('base64url')}7`;
    const ownerPassword = process.env.SEED_OWNER_PASSWORD || gen();
    const cashierPassword = process.env.SEED_CASHIER_PASSWORD || gen();
    const show = (pw: string, env: string) => (process.env[env] ? `(from ${env})` : `${pw}   (generated - change it after first sign-in)`);
    await seedStarterData(handle.db, { ownerPassword, cashierPassword, passwords: passwordsFor(config) });
    console.log('\nStarter data created.\n');
    console.log(`  Owner   : Employee ID EMP001 / username owner`);
    console.log(`            password ${show(ownerPassword, 'SEED_OWNER_PASSWORD')}`);
    console.log(`  Cashier : Employee ID EMP002 / username cashier (City Branch)`);
    console.log(`            password ${show(cashierPassword, 'SEED_CASHIER_PASSWORD')}`);
    if (!process.env.SEED_OWNER_PASSWORD || !process.env.SEED_CASHIER_PASSWORD) console.log('\n  Generated passwords are shown only now. Store them safely.');
    console.log('');
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
