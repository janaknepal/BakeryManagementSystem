import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor, Roles } from '../../common/actor';
import { ZodPipe, zBool, zId, zMoney, zOptText, zPage, zQty } from '../../common/zod.pipe';
import { InventoryService } from './inventory.service';

const dateRange = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() });
const balancesQuery = z.object({
  outletId: zId.optional(),
  itemType: z.enum(['PRODUCT', 'INGREDIENT']).optional(),
  q: zOptText(60),
  lowOnly: zBool.default(false),
});
const movementsQuery = zPage.extend(dateRange.shape).extend({ outletId: zId.optional(), itemId: zId.optional() });
const adjustmentsQuery = zPage.extend(dateRange.shape).extend({ outletId: zId.optional() });
const adjustSchema = z.object({
  outletId: zId,
  itemId: zId,
  quantityDelta: z.number().int().min(-10_000_000).max(10_000_000).refine((v) => v !== 0, 'Cannot be zero'),
  reason: z.enum(['OPENING_BALANCE', 'COUNT_CORRECTION', 'DAMAGED', 'EXPIRED', 'THEFT_LOSS', 'SAMPLE', 'OTHER']),
  note: zOptText(255),
});
const countSchema = z.object({ outletId: zId, itemId: zId, countedQuantity: z.number().int().min(0).max(10_000_000), note: zOptText(255) });
const purchaseSchema = z.object({
  outletId: zId,
  supplierName: z.string().trim().min(1).max(120),
  invoiceRef: zOptText(60),
  notes: zOptText(255),
  lines: z.array(z.object({ itemId: zId, quantity: zQty, lineCost: zMoney })).min(1).max(100),
});

@Controller()
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('inventory/balances')
  balances(@CurrentActor() actor: Actor, @Query(new ZodPipe(balancesQuery)) q: z.infer<typeof balancesQuery>) {
    return this.inventory.balances(actor, q);
  }

  @Get('inventory/movements')
  movements(@CurrentActor() actor: Actor, @Query(new ZodPipe(movementsQuery)) q: z.infer<typeof movementsQuery>) {
    return this.inventory.movements(actor, q);
  }

  @Get('inventory/adjustments')
  adjustments(@CurrentActor() actor: Actor, @Query(new ZodPipe(adjustmentsQuery)) q: z.infer<typeof adjustmentsQuery>) {
    return this.inventory.adjustments(actor, q);
  }

  @Post('inventory/adjustments')
  adjust(@CurrentActor() actor: Actor, @Body(new ZodPipe(adjustSchema)) body: z.infer<typeof adjustSchema>) {
    return this.inventory.adjust(actor, body);
  }

  @Post('inventory/counts')
  count(@CurrentActor() actor: Actor, @Body(new ZodPipe(countSchema)) body: z.infer<typeof countSchema>) {
    return this.inventory.count(actor, body);
  }

  @Roles('OWNER')
  @Get('inventory/reconciliation')
  reconciliation(@CurrentActor() actor: Actor) {
    return this.inventory.reconciliation(actor);
  }

  @Roles('OWNER')
  @Post('purchases')
  createPurchase(@CurrentActor() actor: Actor, @Body(new ZodPipe(purchaseSchema)) body: z.infer<typeof purchaseSchema>) {
    return this.inventory.createPurchase(actor, body);
  }

  @Roles('OWNER')
  @Get('purchases')
  purchases(@CurrentActor() actor: Actor, @Query(new ZodPipe(adjustmentsQuery)) q: z.infer<typeof adjustmentsQuery>) {
    return this.inventory.listPurchases(actor, q);
  }
}
