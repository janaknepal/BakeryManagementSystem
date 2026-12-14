import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor, Roles } from '../../common/actor';
import { ZodPipe, zBool, zId, zMoney, zOptText } from '../../common/zod.pipe';
import { CatalogService } from './catalog.service';

const sku = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,40}$/, '2-40 letters, digits or dashes');
const unit = z.enum(['PCS', 'GRAM', 'ML']);
// Base shapes have no defaults: zod applies defaults even inside .partial(), which would make
// a PATCH silently reset fields. Defaults are added only to the create schemas.
/** Product photo: https:// URL or a site-relative path. An empty string clears it (null). */
const imageUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === '' || /^https:\/\/[^\s"'<>]+$/i.test(v) || /^\/(?!\/)[^\s"'<>]*$/.test(v), 'Use an https:// address or a path starting with /')
  .transform((v) => (v === '' ? null : v));
const productBase = z.object({
  sku,
  name: z.string().trim().min(1).max(120),
  baseUnit: unit,
  categoryId: zId,
  sellingPrice: zMoney,
  taxRateBp: z.number().int().min(0).max(10000),
  barcode: zOptText(64),
  imageUrl: imageUrl.optional(),
  shelfLifeHours: z.number().int().min(1).max(24 * 365).optional(),
  isActive: z.boolean().optional(),
});
const productSchema = productBase.extend({ baseUnit: unit.default('PCS'), taxRateBp: productBase.shape.taxRateBp.default(0) });
const productUpdateSchema = productBase.partial();
const ingredientBase = z.object({
  sku,
  name: z.string().trim().min(1).max(120),
  baseUnit: unit,
  reorderLevel: z.number().int().min(0).max(100_000_000),
  isPerishable: z.boolean(),
  isActive: z.boolean().optional(),
});
const ingredientSchema = ingredientBase.extend({
  reorderLevel: ingredientBase.shape.reorderLevel.default(0),
  isPerishable: z.boolean().default(false),
});
const ingredientUpdateSchema = ingredientBase.partial();
const productQuery = z.object({
  q: zOptText(60),
  categoryId: zId.optional(),
  outletId: zId.optional(),
  includeInactive: zBool.default(false),
});
const uuid = new ParseUUIDPipe({ version: '4' });

@Controller()
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('categories')
  categories(@Query(new ZodPipe(z.object({ includeInactive: zBool.default(false) }))) q: { includeInactive: boolean }) {
    return this.catalog.listCategories(q.includeInactive);
  }

  @Roles('OWNER')
  @Post('categories')
  createCategory(@CurrentActor() actor: Actor, @Body(new ZodPipe(z.object({ name: z.string().trim().min(1).max(80) }))) body: { name: string }) {
    return this.catalog.createCategory(actor, body.name);
  }

  @Roles('OWNER')
  @Patch('categories/:id')
  updateCategory(
    @CurrentActor() actor: Actor,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(z.object({ name: z.string().trim().min(1).max(80).optional(), isActive: z.boolean().optional() }))) body: { name?: string; isActive?: boolean },
  ) {
    return this.catalog.updateCategory(actor, id, body);
  }

  @Get('products')
  products(@CurrentActor() actor: Actor, @Query(new ZodPipe(productQuery)) q: z.infer<typeof productQuery>) {
    return this.catalog.listProducts(actor, q);
  }

  @Get('products/:id')
  product(@Param('id', uuid) id: string) {
    return this.catalog.getProduct(id);
  }

  @Roles('OWNER')
  @Post('products')
  createProduct(@CurrentActor() actor: Actor, @Body(new ZodPipe(productSchema)) body: z.infer<typeof productSchema>) {
    return this.catalog.createProduct(actor, body);
  }

  @Roles('OWNER')
  @Patch('products/:id')
  updateProduct(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(productUpdateSchema)) body: z.infer<typeof productUpdateSchema>) {
    return this.catalog.updateProduct(actor, id, body);
  }

  @Roles('OWNER')
  @Get('ingredients')
  ingredients(@Query(new ZodPipe(z.object({ q: zOptText(60), includeInactive: zBool.default(false) }))) q: { q?: string; includeInactive: boolean }) {
    return this.catalog.listIngredients(q);
  }

  @Roles('OWNER')
  @Post('ingredients')
  createIngredient(@CurrentActor() actor: Actor, @Body(new ZodPipe(ingredientSchema)) body: z.infer<typeof ingredientSchema>) {
    return this.catalog.createIngredient(actor, body);
  }

  @Roles('OWNER')
  @Patch('ingredients/:id')
  updateIngredient(@CurrentActor() actor: Actor, @Param('id', uuid) id: string, @Body(new ZodPipe(ingredientUpdateSchema)) body: z.infer<typeof ingredientUpdateSchema>) {
    return this.catalog.updateIngredient(actor, id, body);
  }
}
