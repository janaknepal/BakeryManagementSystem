/* Applies pending migrations from ./drizzle. Usage: npm run db:migrate */
import { connectDatabase } from './client';
import { loadConfig } from '../config';
import { loadDotEnv } from '../load-env';

async function main() {
  loadDotEnv();
  const config = loadConfig();
  const handle = await connectDatabase(config.databaseUrl, { ssl: config.databaseSsl });
  try {
    await handle.migrate();
    console.log(`Migrations applied (${handle.driver}).`);
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
