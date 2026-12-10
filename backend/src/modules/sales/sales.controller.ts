import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor, Roles } from '../../common/actor';
import { ZodPipe, zId, zMoney, zOptText, zPage, zPositiveMoney, zQty } from '../../common/zod.pipe';
import { SalesService } from './sales.service';

const method = z.enum(['CASH', 'CARD', 'WALLET', 'BANK_TRANSFER']);
const createSchema = z.object({
  outletId: zId,
  customerId: zId.optional(),
  clientRef: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/, '8-64 letters, digits, dash or underscore').optional(),
  items: z.array(z.object({ productItemId: zId, quantity: zQty, discountAmount: zMoney.default(0) })).min(1).max(100),
  payments: z.array(z.object({ method, amount: zPositiveMoney, reference: zOptText(80) })).min(1).max(5),
});
const listQuery = zPage.extend({
  outletId: zId.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  status: z.enum(['COMPLETED', 'VOIDED']).optional(),
  q: zOptText(40),
});
const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('sales')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Post()
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>) {
    return this.sales.create(actor, body);
  }

  @Get()
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.sales.list(actor, q);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', uuid) id: string) {
    return this.sales.get(actor, id);
  }

  @Roles('OWNER')
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(z.object({ reason: z.string().trim().min(3).max(255) }))) body: { reason: string }) {
    return this.sales.void(actor, id, body.reason);
  }
}
