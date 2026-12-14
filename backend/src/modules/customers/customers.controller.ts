import { requireDigitalReference, zTender, zTenderShape } from '../../common/payment-methods';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor, Roles } from '../../common/actor';
import { ZodPipe, zId, zOptText, zPage, zPositiveMoney } from '../../common/zod.pipe';
import { CustomersService } from './customers.service';

const phone = z
  .string()
  .trim()
  .transform((p) => p.replace(/[\s()-]/g, ''))
  .pipe(z.string().regex(/^\+?[0-9]{7,15}$/, 'Enter a valid phone number'));
const customerBase = z.object({
  fullName: z.string().trim().min(1).max(120),
  phone,
  email: z.email().max(120).optional(),
  address: zOptText(255),
  notes: zOptText(255),
});
const tender = zTender;
const specifications = z
  .object({
    flavor: zOptText(60),
    weightGrams: z.number().int().min(100).max(50_000).optional(),
    shape: zOptText(40),
    messageOnCake: zOptText(120),
    designNotes: zOptText(500),
    imageUrl: z.url().max(500).optional(),
  })
  .strict()
  .default({});
const orderSchema = z.object({
  outletId: zId,
  pickupOutletId: zId,
  customerId: zId,
  title: z.string().trim().min(1).max(120),
  specifications,
  dueAt: z.coerce.date(),
  totalAmount: zPositiveMoney,
  advance: tender.optional(),
});
const orderQuery = zPage.extend({
  outletId: zId.optional(),
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',') : undefined))
    .pipe(z.array(z.enum(['PLACED', 'IN_PRODUCTION', 'READY', 'DELIVERED', 'CANCELLED'])).optional()),
  dueFrom: z.coerce.date().optional(),
  dueTo: z.coerce.date().optional(),
  q: zOptText(60),
});
const uuid = new ParseUUIDPipe({ version: '4' });

@Controller()
export class CustomersController {
  constructor(private readonly svc: CustomersService) {}

  @Get('customers')
  list(@Query(new ZodPipe(zPage.extend({ q: zOptText(60) }))) q: { q?: string; limit: number; offset: number }) {
    return this.svc.list(q);
  }

  @Get('customers/:id')
  get(@CurrentActor() actor: Actor, @Param('id', uuid) id: string) {
    return this.svc.get(actor, id);
  }

  @Post('customers')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(customerBase)) body: z.infer<typeof customerBase>) {
    return this.svc.create(actor, body);
  }

  @Patch('customers/:id')
  update(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(customerBase.partial())) body: Partial<z.infer<typeof customerBase>>) {
    return this.svc.update(actor, id, body);
  }

  @Get('orders')
  orders(@CurrentActor() actor: Actor, @Query(new ZodPipe(orderQuery)) q: z.infer<typeof orderQuery>) {
    return this.svc.listOrders(actor, q);
  }

  @Get('orders/:id')
  order(@CurrentActor() actor: Actor, @Param('id', uuid) id: string) {
    return this.svc.getOrder(actor, id);
  }

  @Post('orders')
  createOrder(@CurrentActor() actor: Actor, @Body(new ZodPipe(orderSchema)) body: z.infer<typeof orderSchema>) {
    return this.svc.createOrder(actor, body);
  }

  @Roles('OWNER')
  @Post('orders/:id/status')
  @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(z.object({ status: z.enum(['IN_PRODUCTION', 'READY']) }))) body: { status: 'IN_PRODUCTION' | 'READY' }) {
    return this.svc.setStatus(actor, id, body.status);
  }

  @Post('orders/:id/payments')
  @HttpCode(200)
  addPayment(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(zTenderShape.extend({ outletId: zId }).superRefine(requireDigitalReference))) body: z.infer<typeof tender> & { outletId: string }) {
    return this.svc.addPayment(actor, id, body);
  }

  @Post('orders/:id/deliver')
  @HttpCode(200)
  deliver(@CurrentActor() actor: Actor, @Param('id', uuid) id: string) {
    return this.svc.deliver(actor, id);
  }

  @Roles('OWNER')
  @Post('orders/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(z.object({ reason: z.string().trim().min(3).max(255), refund: tender.optional() }))) body: { reason: string; refund?: z.infer<typeof tender> }) {
    return this.svc.cancelOrder(actor, id, body);
  }
}
