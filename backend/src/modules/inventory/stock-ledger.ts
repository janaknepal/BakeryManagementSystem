import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { items, outlets, stockBalances, stockMovements } from '../../db/schema';
import { conflict } from '../../common/errors';

export type MovementType = (typeof stockMovements.$inferInsert)['movementType'];

export interface StockMovementInput {
  outletId: string;
  itemId: string;
  /** Positive = stock in, negative = stock out. Never zero. */
  delta: number;
  type: MovementType;
  referenceType: string;
  referenceId: string;
  note?: string | null;
}

export interface AppliedMovement {
  outletId: string;
  itemId: string;
  delta: number;
  balanceAfter: number;
}

/**
 * The ONLY way stock changes. Must be called inside a transaction (`tx`).
 *
 * For each movement it atomically updates stock_balances and appends a stock_movements row:
 * - stock in: INSERT ... ON CONFLICT (outlet_id, item_id) DO UPDATE quantity = quantity + delta
 *   (the composite primary key guarantees one balance row per outlet+item);
 * - stock out: UPDATE ... SET quantity = quantity + delta WHERE quantity + delta >= 0.
 *   The conditional update is atomic and takes a row lock, so two concurrent sales of the
 *   last unit cannot both succeed; the loser gets INSUFFICIENT_STOCK.
 *
 * Movements are applied in (outlet, item) order so concurrent transactions lock rows in the
 * same order (no deadlocks). Any failure throws, rolling back the whole business transaction.
 */
export async function applyStockMovements(
  tx: Database,
  actorUserId: string,
  movements: StockMovementInput[],
): Promise<AppliedMovement[]> {
  const ordered = [...movements].sort((a, b) =>
    a.outletId === b.outletId ? a.itemId.localeCompare(b.itemId) : a.outletId.localeCompare(b.outletId),
  );
  const applied: AppliedMovement[] = [];

  for (const m of ordered) {
    if (!Number.isInteger(m.delta) || m.delta === 0) throw new Error(`Invalid stock delta ${m.delta}`);
    let balanceAfter: number;

    if (m.delta > 0) {
      const [row] = await tx
        .insert(stockBalances)
        .values({ outletId: m.outletId, itemId: m.itemId, quantity: m.delta })
        .onConflictDoUpdate({
          target: [stockBalances.outletId, stockBalances.itemId],
          set: { quantity: sql`${stockBalances.quantity} + ${m.delta}`, updatedAt: sql`now()` },
        })
        .returning({ quantity: stockBalances.quantity });
      balanceAfter = row.quantity;
    } else {
      const [row] = await tx
        .update(stockBalances)
        .set({ quantity: sql`${stockBalances.quantity} + ${m.delta}`, updatedAt: sql`now()` })
        .where(
          and(
            eq(stockBalances.outletId, m.outletId),
            eq(stockBalances.itemId, m.itemId),
            sql`${stockBalances.quantity} + ${m.delta} >= 0`,
          ),
        )
        .returning({ quantity: stockBalances.quantity });
      if (!row) throw await insufficientStock(tx, m);
      balanceAfter = row.quantity;
    }

    await tx.insert(stockMovements).values({
      outletId: m.outletId,
      itemId: m.itemId,
      movementType: m.type,
      quantityDelta: m.delta,
      balanceAfter,
      referenceType: m.referenceType,
      referenceId: m.referenceId,
      note: m.note ?? null,
      createdById: actorUserId,
    });
    applied.push({ outletId: m.outletId, itemId: m.itemId, delta: m.delta, balanceAfter });
  }
  return applied;
}

async function insufficientStock(tx: Database, m: StockMovementInput) {
  const [info] = await tx
    .select({ itemName: items.name, unit: items.baseUnit, outletName: outlets.name })
    .from(items)
    .innerJoin(outlets, eq(outlets.id, m.outletId))
    .where(eq(items.id, m.itemId));
  const [bal] = await tx
    .select({ quantity: stockBalances.quantity })
    .from(stockBalances)
    .where(and(eq(stockBalances.outletId, m.outletId), eq(stockBalances.itemId, m.itemId)));
  const available = bal?.quantity ?? 0;
  return conflict(
    'INSUFFICIENT_STOCK',
    `Not enough ${info?.itemName ?? 'stock'} at ${info?.outletName ?? 'this outlet'}: ${available} ${info?.unit ?? ''} available, ${-m.delta} needed.`,
    { outletId: m.outletId, itemId: m.itemId, available, requested: -m.delta },
  );
}

/**
 * Integrity check: every balance must equal the sum of its ledger entries.
 * Returns the rows that disagree (should always be empty).
 */
export async function findLedgerMismatches(db: Database) {
  const res = await db.execute(sql`
    select coalesce(b.outlet_id, l.outlet_id) as "outletId",
           coalesce(b.item_id, l.item_id)     as "itemId",
           coalesce(b.quantity, 0)::int        as "balance",
           coalesce(l.total, 0)::int           as "ledgerTotal"
    from stock_balances b
    full outer join (
      select outlet_id, item_id, sum(quantity_delta) as total
      from stock_movements group by outlet_id, item_id
    ) l on l.outlet_id = b.outlet_id and l.item_id = b.item_id
    where coalesce(b.quantity, 0) <> coalesce(l.total, 0)`);
  return (res as unknown as { rows: { outletId: string; itemId: string; balance: number; ledgerTotal: number }[] }).rows;
}
