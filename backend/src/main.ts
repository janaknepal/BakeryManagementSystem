import { Logger } from '@nestjs/common';
import { createApp } from './app';
import { loadConfig } from './config';
import { connectDatabase, describeDatabaseUrl } from './db/client';
import { prepareDatabase } from './db/startup';
import { passwordsFor } from './common/passwords';
import { loadDotEnv } from './load-env';

async function bootstrap() {
  loadDotEnv();
  const config = loadConfig();
  const handle = await connectDatabase(config.databaseUrl, { ssl: config.databaseSsl });
  new Logger('Bootstrap').log(`Database: ${describeDatabaseUrl(config.databaseUrl)} (${handle.driver}, ssl ${handle.driver === 'pglite' ? 'n/a' : config.databaseSsl})`);
  try {
    await prepareDatabase(handle, config, passwordsFor(config));
  } catch (err) {
    await handle.close();
    throw err;
  }
  const app = await createApp(config, handle.db);
  app.enableShutdownHooks();
  // Render and similar hosts provide PORT; HOST defaults to 0.0.0.0.
  await app.listen({ port: config.port, host: config.host });
  new Logger('Bootstrap').log(`Bakery API listening on http://${config.host}:${config.port}/api (${handle.driver}, ${config.env})`);

  const shutdown = async () => {
    await app.close();
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
