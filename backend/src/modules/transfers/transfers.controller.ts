import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor, Roles } from '../../common/actor';
import { ZodPipe, zId, zOptText, zPage, zQty } from '../../common/zod.pipe';
import { TransfersService } from './transfers.service';

const statuses = ['REQUESTED', 'DRAFT', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED_SHORT', 'CANCELLED'] as const;
const createSchema = z.object({
  fromOutletId: zId,
  toOutletId: zId,
  notes: zOptText(255),
  lines: z.array(z.object({ itemId: zId, quantity: zQty })).min(1).max(100),
});
const receiveSchema = z.object({
  note: zOptText(255),
  lines: z.array(z.object({ lineId: zId, quantity: z.number().int().min(0).max(10_000_000) })).min(1).max(100).optional(),
});
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(255) });
const listQuery = zPage.extend({
  outletId: zId.optional(),
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',') : undefined))
    .pipe(z.array(z.enum(statuses)).optional()),
});
const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.transfers.list(actor, q);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', uuid) id: string) {
    return this.transfers.get(actor, id);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>) {
    return this.transfers.create(actor, body);
  }

  @Post(':id/dispatch')
  @HttpCode(200)
  dispatch(@CurrentActor() actor: Actor, @Param('id', uuid) id: string) {
    return this.transfers.dispatch(actor, id);
  }

  @Post(':id/receive')
  @HttpCode(200)
  receive(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(receiveSchema)) body: z.infer<typeof receiveSchema>) {
    return this.transfers.receive(actor, id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(reasonSchema)) body: { reason: string }) {
    return this.transfers.cancel(actor, id, body.reason);
  }

  @Roles('OWNER')
  @Post(':id/close-short')
  @HttpCode(200)
  closeShort(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(reasonSchema)) body: { reason: string }) {
    return this.transfers.closeShort(actor, id, body.reason);
  }
}
