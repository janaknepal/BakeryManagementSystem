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
export interface ConnectOptions {
  /** TLS to PostgreSQL. Ignored for pglite. Default: disable. */
  ssl?: 'disable' | 'require' | 'verify';
  /** Attempts to reach PostgreSQL before giving up (a hosted database may still be waking up). */
  retries?: number;
  poolMax?: number;
}

/** Host/database part of a URL with the user name and password removed, safe for logs. */
export function describeDatabaseUrl(url: string) {
  if (url.startsWith('pglite://')) return url;
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}${u.port ? ':' + u.port : ''}${u.pathname}`;
  } catch {
    return url.split('://')[0] + '://(unparseable URL)';
  }
}

export async function connectDatabase(url: string, opts: ConnectOptions = {}): Promise<DatabaseHandle> {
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
    const ssl = opts.ssl ?? 'disable';
    const pool = new Pool({
      connectionString: url,
      max: opts.poolMax ?? 10,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      ssl: ssl === 'disable' ? undefined : { rejectUnauthorized: ssl === 'verify' },
    });
    // An idle client losing its connection (database restart, network blip) must not crash the server.
    pool.on('error', (err) => console.error(`[database] idle connection error: ${err.message}`));
    const attempts = Math.max(1, opts.retries ?? 5);
    for (let i = 1; ; i++) {
      try {
        const c = await pool.connect();
        c.release();
        break;
      } catch (err) {
        const reason = err instanceof Error ? err.message.replace(url, '(DATABASE_URL)') : String(err);
        if (i >= attempts) {
          await pool.end().catch(() => undefined);
          throw new Error(`Cannot connect to the database at ${describeDatabaseUrl(url)} after ${attempts} attempt(s): ${reason}`);
        }
        console.error(`[database] connection attempt ${i}/${attempts} failed (${reason}); retrying...`);
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** (i - 1), 8000)));
      }
    }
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
