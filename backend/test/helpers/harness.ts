import { passwordsFor } from '../../src/common/passwords';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../../src/app';
import { loadConfig, type AppConfig } from '../../src/config';
import { connectDatabase, type Database, type DatabaseHandle } from '../../src/db/client';
import { seedStarterData, type SeedResult } from '../../src/db/seed-data';
import { RateLimiter } from '../../src/common/rate-limiter';

export const OWNER_PASSWORD = 'Owner-pass-2026';
export const CASHIER_PASSWORD = 'Cashier-pass-2026';

export interface ApiResponse<T = any> {
  status: number;
  body: T;
  setCookie: string[];
}

/** One isolated app + in-memory PostgreSQL (PGlite) per test file, seeded with starter data. */
export class Harness {
  app!: NestFastifyApplication;
  db!: Database;
  config!: AppConfig;
  seed!: SeedResult;
  private handle!: DatabaseHandle;

  /**
   * Default: in-memory PGlite. Set TEST_DATABASE_URL=postgres://... to run the same tests against a
   * real PostgreSQL server (real row locks / connection pool). That database is WIPED before
   * every test file - point it at a throw-away database only.
   */
  static async start(env: Record<string, string> = {}): Promise<Harness> {
    const h = new Harness();
    const url = process.env.TEST_DATABASE_URL || 'pglite://memory';
    h.handle = await connectDatabase(url);
    if (url.startsWith('postgres')) {
      const { sql } = await import('drizzle-orm');
      await h.handle.db.execute(sql.raw('DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;'));
    }
    await h.handle.migrate();
    h.db = h.handle.db;
    h.config = loadConfig({ DATABASE_URL: 'pglite://memory', NODE_ENV: 'test', BUSINESS_TIMEZONE: 'Asia/Kathmandu', ...env } as NodeJS.ProcessEnv);
    h.seed = await seedStarterData(h.db, { ownerPassword: OWNER_PASSWORD, cashierPassword: CASHIER_PASSWORD, passwords: passwordsFor(h.config) });
    h.app = await createApp(h.config, h.db);
    return h;
  }

  async stop() {
    await this.app.close();
    await this.handle.close();
  }

  resetRateLimits() {
    this.app.get(RateLimiter).reset();
  }

  /**
   * Calls the API like the browser does. `token` is the session cookie value: it is sent as the
   * HttpOnly `bms_session` cookie, and state-changing requests carry the anti-CSRF header
   * (pass `csrf: false` to test that the server refuses them without it).
   */
  async api<T = any>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    opts: { token?: string; body?: unknown; headers?: Record<string, string>; csrf?: boolean } = {},
  ): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = {};
    if (method !== 'GET' && opts.csrf !== false) headers['x-requested-with'] = 'XMLHttpRequest';
    if (opts.token) headers.cookie = `bms_session=${opts.token}`;
    Object.assign(headers, opts.headers ?? {});
    const res = await this.app.inject({ method, url: `/api${url}`, headers, payload: opts.body as never });
    let body: any = res.body;
    try {
      body = res.body ? JSON.parse(res.body) : undefined;
    } catch {
      /* non-JSON */
    }
    const setCookie = res.headers['set-cookie'];
    return { status: res.statusCode, body, setCookie: Array.isArray(setCookie) ? setCookie : setCookie ? [String(setCookie)] : [] };
  }

  /** Signs in with Employee ID or username. `token` is the session cookie the server set (if any). */
  async login(identifier: string, password: string, opts: { priorToken?: string; ip?: string } = {}) {
    const r = await this.api('POST', '/auth/login', {
      token: opts.priorToken,
      body: { identifier, password },
      headers: opts.ip ? { 'x-forwarded-for': opts.ip } : undefined,
    });
    const cookie = r.setCookie.find((c) => c.startsWith('bms_session='));
    const token = cookie ? cookie.slice('bms_session='.length).split(';')[0] : undefined;
    return { ...r, token: token || undefined, cookie };
  }

  async ownerToken(): Promise<string> {
    const r = await this.login('EMP001', OWNER_PASSWORD);
    if (r.status !== 200 || !r.token) throw new Error(`owner login failed: ${JSON.stringify(r.body)}`);
    return r.token;
  }

  /** The seeded branch cashier (EMP002), signed in with Employee ID + password. */
  async cashierToken(identifier = 'EMP002', password = CASHIER_PASSWORD): Promise<string> {
    const r = await this.login(identifier, password);
    if (r.status !== 200 || !r.token) throw new Error(`cashier login failed: ${JSON.stringify(r.body)}`);
    return r.token;
  }

  async balance(outletId: string, itemId: string): Promise<number> {
    const { stockBalances } = await import('../../src/db/schema');
    const { and, eq } = await import('drizzle-orm');
    const [row] = await this.db.select().from(stockBalances).where(and(eq(stockBalances.outletId, outletId), eq(stockBalances.itemId, itemId)));
    return row?.quantity ?? 0;
  }
}
