import fs from 'node:fs';
import path from 'node:path';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import * as schema from './schema';

/**
 * Database handle used everywhere. A transaction (`db.transaction(tx => ...)`) is also a
 * Database, so domain functions accept either and compose inside one transaction.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Database = PgDatabase<any, typeof schema>;

export const DB = Symbol('DB');

export const MIGRATIONS_FOLDER = path.resolve(__dirname, '../../drizzle');

export interface DatabaseHandle {
  db: Database;
  driver: 'pglite' | 'node-postgres';
  migrate(): Promise<void>;
  close(): Promise<void>;
}

/**
 * - `postgres://...` -> node-postgres connection pool (production).
 * - `pglite://<dir>` -> embedded PostgreSQL (WASM) persisted in <dir> (local development).
 * - `pglite://memory` -> in-memory embedded PostgreSQL (tests).
 */
export async function connectDatabase(url: string): Promise<DatabaseHandle> {
  if (url.startsWith('pglite://')) {
    const target = url.slice('pglite://'.length);
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    const inMemory = target === 'memory' || target === '';
    if (!inMemory) fs.mkdirSync(path.resolve(target), { recursive: true });
    const client = inMemory ? new PGlite() : new PGlite(path.resolve(target));
    const db = drizzle(client, { schema });
    return {
      db: db as unknown as Database,
      driver: 'pglite',
      migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
      close: () => client.close(),
    };
  }
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    const { Pool } = await import('pg');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    const pool = new Pool({ connectionString: url, max: 10 });
    const db = drizzle(pool, { schema });
    return {
      db: db as unknown as Database,
      driver: 'node-postgres',
      migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
      close: () => pool.end(),
    };
  }
  throw new Error('DATABASE_URL must start with postgres://, postgresql:// or pglite://');
}
