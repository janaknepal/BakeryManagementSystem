import { z } from 'zod';

const configSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  BUSINESS_TIMEZONE: z.string().default('Asia/Kathmandu'),
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(15),
  SESSION_MAX_HOURS: z.coerce.number().int().positive().default(12),
  /** Mark the session cookie Secure (HTTPS only). Defaults to on in production. */
  SESSION_COOKIE_SECURE: z.enum(['true', 'false', 'auto']).default('auto'),
  CASHIER_MAX_DISCOUNT_PERCENT: z.coerce.number().min(0).max(100).default(10),
  /** Comma-separated list of allowed browser origins (CORS). Empty = same origin only. */
  CORS_ORIGINS: z.string().default(''),
  /** Folder with the built frontend (served by the API in single-server deployments). */
  STATIC_DIR: z.string().default(''),
});

export type AppConfig = {
  databaseUrl: string;
  port: number;
  host: string;
  env: 'development' | 'test' | 'production';
  businessTimezone: string;
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  cookieSecure: boolean;
  cashierMaxDiscountPercent: number;
  corsOrigins: string[];
  staticDir: string;
};

export const CONFIG = Symbol('CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const c = parsed.data;
  // Fail fast on an unknown time zone instead of producing wrong reports.
  new Intl.DateTimeFormat('en-US', { timeZone: c.BUSINESS_TIMEZONE });
  return {
    databaseUrl: c.DATABASE_URL,
    port: c.PORT,
    host: c.HOST,
    env: c.NODE_ENV,
    businessTimezone: c.BUSINESS_TIMEZONE,
    sessionIdleMinutes: c.SESSION_IDLE_MINUTES,
    sessionMaxHours: c.SESSION_MAX_HOURS,
    cookieSecure: c.SESSION_COOKIE_SECURE === 'auto' ? c.NODE_ENV === 'production' : c.SESSION_COOKIE_SECURE === 'true',
    cashierMaxDiscountPercent: c.CASHIER_MAX_DISCOUNT_PERCENT,
    corsOrigins: c.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    staticDir: c.STATIC_DIR,
  };
}
