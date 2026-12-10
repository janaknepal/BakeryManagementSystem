import { sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { documentSequences } from '../db/schema';

/**
 * Next gap-free number for a document series. Must run inside the business transaction:
 * the row lock taken by the upsert serialises concurrent callers, and a rollback
 * also rolls back the increment, so numbers are never skipped.
 */
export async function nextSequence(tx: Database, key: string): Promise<number> {
  const [row] = await tx
    .insert(documentSequences)
    .values({ key, nextValue: 2 })
    .onConflictDoUpdate({ target: documentSequences.key, set: { nextValue: sql`${documentSequences.nextValue} + 1` } })
    .returning({ nextValue: documentSequences.nextValue });
  return row.nextValue - 1;
}

/** e.g. documentNumber(tx, 'B', 'SO1', '2026') -> "B-SO1-2026-000042" */
export async function documentNumber(tx: Database, prefix: string, outletCode: string, year: string): Promise<string> {
  const n = await nextSequence(tx, `${prefix}:${outletCode}:${year}`);
  return `${prefix}-${outletCode}-${year}-${String(n).padStart(6, '0')}`;
}
