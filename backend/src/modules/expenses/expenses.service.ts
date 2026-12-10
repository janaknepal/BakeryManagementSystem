import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, lte, type SQL } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config';
import { DB, type Database } from '../../db/client';
import { expenses, outlets, users } from '../../db/schema';
import { Actor, assertOutletAccess, assertOwner, outletScope } from '../../common/actor';
import { audit } from '../../common/audit';
import { businessDate } from '../../common/business-time';
import { badRequest, conflict, notFound } from '../../common/errors';
import { getOutletOrThrow } from '../inventory/inventory.service';

type Category = (typeof expenses.$inferInsert)['category'];
type Method = (typeof expenses.$inferInsert)['paymentMethod'];

@Injectable()
export class ExpensesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async create(actor: Actor, input: { outletId: string; category: Category; amount: number; description: string; expenseDate?: string; paymentMethod: Method }) {
    assertOutletAccess(actor, input.outletId);
    await getOutletOrThrow(this.db, input.outletId);
    const today = businessDate(this.config.businessTimezone);
    const expenseDate = input.expenseDate ?? today;
    if (expenseDate > today) throw badRequest('An expense date cannot be in the future.');
    return this.db.transaction(async (tx) => {
      const [e] = await tx.insert(expenses).values({ ...input, expenseDate, createdById: actor.userId }).returning();
      await audit(tx, actor, { action: 'EXPENSE_RECORDED', entityType: 'expense', entityId: e.id, outletId: e.outletId, after: e });
      return e;
    });
  }

  list(actor: Actor, f: { outletId?: string; from?: string; to?: string; includeVoided: boolean; limit: number; offset: number }) {
    const scope = outletScope(actor, f.outletId);
    const conds: SQL[] = [];
    if (scope) conds.push(inArray(expenses.outletId, scope));
    if (f.from) conds.push(gte(expenses.expenseDate, f.from));
    if (f.to) conds.push(lte(expenses.expenseDate, f.to));
    if (!f.includeVoided) conds.push(isNull(expenses.voidedAt));
    return this.db
      .select({
        id: expenses.id,
        outletId: expenses.outletId,
        outletCode: outlets.code,
        category: expenses.category,
        amount: expenses.amount,
        description: expenses.description,
        expenseDate: expenses.expenseDate,
        paymentMethod: expenses.paymentMethod,
        createdBy: users.fullName,
        createdAt: expenses.createdAt,
        voidedAt: expenses.voidedAt,
        voidReason: expenses.voidReason,
      })
      .from(expenses)
      .innerJoin(outlets, eq(outlets.id, expenses.outletId))
      .innerJoin(users, eq(users.id, expenses.createdById))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt))
      .limit(f.limit)
      .offset(f.offset);
  }

  async void(actor: Actor, id: string, reason: string) {
    assertOwner(actor);
    return this.db.transaction(async (tx) => {
      const [e] = await tx.select().from(expenses).where(eq(expenses.id, id)).for('update');
      if (!e) throw notFound('Expense');
      if (e.voidedAt) throw conflict('INVALID_STATE', 'This expense is already voided.');
      const [after] = await tx.update(expenses).set({ voidedAt: new Date(), voidedById: actor.userId, voidReason: reason }).where(eq(expenses.id, id)).returning();
      await audit(tx, actor, { action: 'EXPENSE_VOIDED', entityType: 'expense', entityId: id, outletId: e.outletId, after: { reason } });
      return after;
    });
  }
}
