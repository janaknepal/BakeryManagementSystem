import { sql } from 'drizzle-orm';
import type { Database } from '../db/client';

/** Calendar date (YYYY-MM-DD) of `at` in the business time zone. */
export function businessDate(timeZone: string, at = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** UTC instants for the start (inclusive) and end (exclusive) of a business day. Uses Postgres tz rules. */
export async function businessDayRange(db: Database, date: string, timeZone: string): Promise<{ start: Date; end: Date }> {
  const res = await db.execute<{ start: Date | string; end: Date | string }>(
    sql`select (${date}::date::timestamp at time zone ${timeZone}) as "start",
               ((${date}::date + 1)::timestamp at time zone ${timeZone}) as "end"`,
  );
  const row = (res as unknown as { rows: { start: Date | string; end: Date | string }[] }).rows[0];
  return { start: new Date(row.start), end: new Date(row.end) };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
