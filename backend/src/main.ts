import { Logger } from '@nestjs/common';
import { createApp } from './app';
import { loadConfig } from './config';
import { connectDatabase } from './db/client';
import { loadDotEnv } from './load-env';

async function bootstrap() {
  loadDotEnv();
  const config = loadConfig();
  const handle = await connectDatabase(config.databaseUrl);
  if (handle.driver === 'pglite') {
    // Embedded dev database: keep it migrated automatically. Production runs `npm run db:migrate`.
    await handle.migrate();
  }
  const app = await createApp(config, handle.db);
  app.enableShutdownHooks();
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
  console.error(err);
  process.exit(1);
});
