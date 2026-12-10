import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { CONFIG, type AppConfig } from '../../config';
import { DB, type Database } from '../../db/client';
import { ingredients, items, outlets, productionBatches, productionConsumptions, products, recipeLines, recipes, users } from '../../db/schema';
import { Actor, assertOwner } from '../../common/actor';
import { audit } from '../../common/audit';
import { businessDate } from '../../common/business-time';
import { badRequest, conflict, notFound } from '../../common/errors';
import { documentNumber } from '../../common/sequence';
import { getOutletOrThrow } from '../inventory/inventory.service';
import { applyStockMovements } from '../inventory/stock-ledger';

/**
 * Ingredient needed for `produced` units when the recipe makes `yieldQty` units with
 * `lineQty` of the ingredient. Rounded up: we never under-record consumption.
 */
/** Largest quantity a stock row can hold (Postgres integer). */
const MAX_STOCK_QUANTITY = 2_147_483_647;

export function scaleConsumption(lineQty: number, yieldQty: number, produced: number): number {
  return Math.ceil((lineQty * produced) / yieldQty);
}

@Injectable()
export class ProductionService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /* ---------------- recipes */

  /** Saves a new recipe version for the product and makes it the active one. */
  async createRecipe(actor: Actor, input: { productItemId: string; yieldQuantity: number; notes?: string; lines: { ingredientItemId: string; quantity: number }[] }) {
    assertOwner(actor);
    const ids = input.lines.map((l) => l.ingredientItemId);
    if (new Set(ids).size !== ids.length) throw badRequest('Each ingredient may appear only once in a recipe.');
    const [product] = await this.db.select().from(products).where(eq(products.itemId, input.productItemId));
    if (!product) throw notFound('Product');
    const found = await this.db.select({ id: ingredients.itemId }).from(ingredients).where(inArray(ingredients.itemId, ids));
    if (found.length !== ids.length) throw badRequest('Every recipe line must be an existing ingredient.');

    return this.db.transaction(async (tx) => {
      // Lock the product's recipes so two concurrent edits cannot both pick the same version.
      const existing = await tx.select({ version: recipes.version }).from(recipes).where(eq(recipes.productItemId, input.productItemId)).for('update');
      const version = existing.reduce((m, r) => Math.max(m, r.version), 0) + 1;
      await tx.update(recipes).set({ isActive: false }).where(and(eq(recipes.productItemId, input.productItemId), eq(recipes.isActive, true)));
      const [recipe] = await tx
        .insert(recipes)
        .values({ productItemId: input.productItemId, version, yieldQuantity: input.yieldQuantity, notes: input.notes ?? null, createdById: actor.userId })
        .returning();
      await tx.insert(recipeLines).values(input.lines.map((l) => ({ recipeId: recipe.id, ...l })));
      await audit(tx, actor, { action: 'RECIPE_SAVED', entityType: 'recipe', entityId: recipe.id, after: { ...input, version } });
      return this.getRecipe(recipe.id, tx);
    });
  }

  async getRecipe(id: string, exec: Database = this.db) {
    const [r] = await exec
      .select({ recipe: recipes, productName: items.name })
      .from(recipes)
      .innerJoin(items, eq(items.id, recipes.productItemId))
      .where(eq(recipes.id, id));
    if (!r) throw notFound('Recipe');
    const lines = await exec
      .select({ id: recipeLines.id, ingredientItemId: recipeLines.ingredientItemId, name: items.name, baseUnit: items.baseUnit, quantity: recipeLines.quantity })
      .from(recipeLines)
      .innerJoin(items, eq(items.id, recipeLines.ingredientItemId))
      .where(eq(recipeLines.recipeId, id))
      .orderBy(items.name);
    return { ...r.recipe, productName: r.productName, lines };
  }

  async listRecipes(productItemId?: string) {
    const rows = await this.db
      .select({ id: recipes.id, productItemId: recipes.productItemId, productName: items.name, version: recipes.version, yieldQuantity: recipes.yieldQuantity, isActive: recipes.isActive, createdAt: recipes.createdAt })
      .from(recipes)
      .innerJoin(items, eq(items.id, recipes.productItemId))
      .where(productItemId ? eq(recipes.productItemId, productItemId) : eq(recipes.isActive, true))
      .orderBy(items.name, desc(recipes.version));
    return rows;
  }

  /* ---------------- production batches */

  /**
   * Records a completed production run in ONE transaction:
   *  - ingredients are deducted (active recipe scaled to the produced quantity, or the
   *    owner's actual quantities when given) - fails with INSUFFICIENT_STOCK if short;
   *  - finished products are added to the producing outlet's stock.
   */
  async produce(
    actor: Actor,
    input: { outletId: string; productItemId: string; producedQuantity: number; plannedQuantity?: number; notes?: string; consumptionOverrides?: { ingredientItemId: string; quantity: number }[] },
  ) {
    assertOwner(actor);
    const outlet = await getOutletOrThrow(this.db, input.outletId);
    if (outlet.type !== 'MAIN') throw badRequest('Production is recorded at the main outlet only.');
    const [product] = await this.db
      .select({ id: items.id, name: items.name, isActive: items.isActive })
      .from(products)
      .innerJoin(items, eq(items.id, products.itemId))
      .where(eq(products.itemId, input.productItemId));
    if (!product || !product.isActive) throw notFound('Active product');
    const [recipe] = await this.db.select().from(recipes).where(and(eq(recipes.productItemId, input.productItemId), eq(recipes.isActive, true)));
    if (!recipe) throw conflict('NO_RECIPE', `${product.name} has no active recipe. Add a recipe first.`);
    const lines = await this.db.select().from(recipeLines).where(eq(recipeLines.recipeId, recipe.id));

    const overrides = new Map((input.consumptionOverrides ?? []).map((o) => [o.ingredientItemId, o.quantity]));
    for (const id of overrides.keys()) {
      if (!lines.some((l) => l.ingredientItemId === id)) throw badRequest('An actual-usage line is not part of the recipe.');
    }
    const consumption = lines
      .map((l) => ({
        ingredientItemId: l.ingredientItemId,
        quantity: overrides.get(l.ingredientItemId) ?? scaleConsumption(l.quantity, recipe.yieldQuantity, input.producedQuantity),
      }))
      .filter((c) => c.quantity > 0);
    // Guard the 32-bit stock columns: a huge batch would otherwise overflow before the stock check.
    if (consumption.some((c) => c.quantity > MAX_STOCK_QUANTITY)) throw badRequest('This batch is far larger than the recipe allows. Check the quantity produced.');

    return this.db.transaction(async (tx) => {
      const batchNo = await documentNumber(tx, 'PB', outlet.code, businessDate(this.config.businessTimezone).slice(0, 4));
      const [batch] = await tx
        .insert(productionBatches)
        .values({
          batchNo,
          outletId: input.outletId,
          productItemId: input.productItemId,
          recipeId: recipe.id,
          plannedQuantity: input.plannedQuantity ?? null,
          producedQuantity: input.producedQuantity,
          notes: input.notes ?? null,
          producedById: actor.userId,
        })
        .returning();
      if (consumption.length) await tx.insert(productionConsumptions).values(consumption.map((c) => ({ batchId: batch.id, ...c })));
      await applyStockMovements(tx, actor.userId, [
        ...consumption.map((c) => ({ outletId: input.outletId, itemId: c.ingredientItemId, delta: -c.quantity, type: 'PRODUCTION_OUT' as const, referenceType: 'production_batch', referenceId: batch.id })),
        { outletId: input.outletId, itemId: input.productItemId, delta: input.producedQuantity, type: 'PRODUCTION_IN' as const, referenceType: 'production_batch', referenceId: batch.id },
      ]);
      await audit(tx, actor, { action: 'PRODUCTION_RECORDED', entityType: 'production_batch', entityId: batch.id, outletId: input.outletId, after: { batchNo, product: product.name, producedQuantity: input.producedQuantity, recipeVersion: recipe.version, consumption } });
      return { ...batch, productName: product.name, recipeVersion: recipe.version, consumption };
    });
  }

  async listBatches(actor: Actor, f: { from?: Date; to?: Date; productItemId?: string; limit: number; offset: number }) {
    assertOwner(actor);
    const conds: SQL[] = [];
    if (f.from) conds.push(gte(productionBatches.producedAt, f.from));
    if (f.to) conds.push(lt(productionBatches.producedAt, f.to));
    if (f.productItemId) conds.push(eq(productionBatches.productItemId, f.productItemId));
    return this.db
      .select({
        id: productionBatches.id,
        batchNo: productionBatches.batchNo,
        outletCode: outlets.code,
        productItemId: productionBatches.productItemId,
        productName: items.name,
        plannedQuantity: productionBatches.plannedQuantity,
        producedQuantity: productionBatches.producedQuantity,
        notes: productionBatches.notes,
        producedBy: users.fullName,
        producedAt: productionBatches.producedAt,
        ingredientLines: sql<number>`(select count(*) from production_consumptions pc where pc.batch_id = ${productionBatches.id})::int`,
      })
      .from(productionBatches)
      .innerJoin(items, eq(items.id, productionBatches.productItemId))
      .innerJoin(outlets, eq(outlets.id, productionBatches.outletId))
      .innerJoin(users, eq(users.id, productionBatches.producedById))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(productionBatches.producedAt))
      .limit(f.limit)
      .offset(f.offset);
  }

  async getBatch(actor: Actor, id: string) {
    assertOwner(actor);
    const [b] = await this.db
      .select({ batch: productionBatches, productName: items.name })
      .from(productionBatches)
      .innerJoin(items, eq(items.id, productionBatches.productItemId))
      .where(eq(productionBatches.id, id));
    if (!b) throw notFound('Production batch');
    const consumption = await this.db
      .select({ ingredientItemId: productionConsumptions.ingredientItemId, name: items.name, baseUnit: items.baseUnit, quantity: productionConsumptions.quantity })
      .from(productionConsumptions)
      .innerJoin(items, eq(items.id, productionConsumptions.ingredientItemId))
      .where(eq(productionConsumptions.batchId, id));
    return { ...b.batch, productName: b.productName, consumption };
  }
}
