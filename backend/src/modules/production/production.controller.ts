import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor, Roles } from '../../common/actor';
import { ZodPipe, zId, zOptText, zPage, zQty } from '../../common/zod.pipe';
import { ProductionService } from './production.service';

const recipeSchema = z.object({
  productItemId: zId,
  yieldQuantity: zQty,
  notes: zOptText(255),
  lines: z.array(z.object({ ingredientItemId: zId, quantity: zQty })).min(1).max(60),
});
const produceSchema = z.object({
  outletId: zId,
  productItemId: zId,
  producedQuantity: zQty,
  plannedQuantity: zQty.optional(),
  notes: zOptText(255),
  consumptionOverrides: z.array(z.object({ ingredientItemId: zId, quantity: z.number().int().min(0).max(10_000_000) })).max(60).optional(),
});
const batchQuery = zPage.extend({ from: z.coerce.date().optional(), to: z.coerce.date().optional(), productItemId: zId.optional() });
const uuid = new ParseUUIDPipe({ version: '4' });

@Roles('OWNER')
@Controller()
export class ProductionController {
  constructor(private readonly production: ProductionService) {}

  @Get('recipes')
  recipes(@Query(new ZodPipe(z.object({ productItemId: zId.optional() }))) q: { productItemId?: string }) {
    return this.production.listRecipes(q.productItemId);
  }

  @Get('recipes/:id')
  recipe(@Param('id', uuid) id: string) {
    return this.production.getRecipe(id);
  }

  @Post('recipes')
  createRecipe(@CurrentActor() actor: Actor, @Body(new ZodPipe(recipeSchema)) body: z.infer<typeof recipeSchema>) {
    return this.production.createRecipe(actor, body);
  }

  @Get('production-batches')
  batches(@CurrentActor() actor: Actor, @Query(new ZodPipe(batchQuery)) q: z.infer<typeof batchQuery>) {
    return this.production.listBatches(actor, q);
  }

  @Get('production-batches/:id')
  batch(@CurrentActor() actor: Actor, @Param('id', uuid) id: string) {
    return this.production.getBatch(actor, id);
  }

  @Post('production-batches')
  produce(@CurrentActor() actor: Actor, @Body(new ZodPipe(produceSchema)) body: z.infer<typeof produceSchema>) {
    return this.production.produce(actor, body);
  }
}
