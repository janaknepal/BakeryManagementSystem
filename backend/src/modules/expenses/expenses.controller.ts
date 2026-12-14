import { PAYMENT_METHODS } from '../../common/payment-methods';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor, Roles } from '../../common/actor';
import { ZodPipe, zBool, zDate, zId, zPage, zPositiveMoney } from '../../common/zod.pipe';
import { ExpensesService } from './expenses.service';

const createSchema = z.object({
  outletId: zId,
  category: z.enum(['RENT', 'UTILITIES', 'SALARY', 'TRANSPORT', 'MAINTENANCE', 'PACKAGING', 'MARKETING', 'OTHER']),
  amount: zPositiveMoney,
  description: z.string().trim().min(1).max(255),
  expenseDate: zDate.optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).default('CASH'),
});
const listQuery = zPage.extend({ outletId: zId.optional(), from: zDate.optional(), to: zDate.optional(), includeVoided: zBool.default(false) });
const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Post()
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>) {
    return this.expenses.create(actor, body);
  }

  @Get()
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.expenses.list(actor, q);
  }

  @Roles('OWNER')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(z.object({ reason: z.string().trim().min(3).max(255) }))) body: { reason: string }) {
    return this.expenses.void(actor, id, body.reason);
  }
}
