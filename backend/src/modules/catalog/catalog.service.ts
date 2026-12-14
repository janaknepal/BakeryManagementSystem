import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { DB, type Database } from '../../db/client';
import { categories, ingredients, items, products, stockBalances } from '../../db/schema';
import { Actor, assertOutletAccess } from '../../common/actor';
import { audit } from '../../common/audit';
import { notFound } from '../../common/errors';

export interface ProductInput {
  sku: string;
  name: string;
  baseUnit: 'PCS' | 'GRAM' | 'ML';
  categoryId: string;
  sellingPrice: number;
  taxRateBp: number;
  barcode?: string;
  imageUrl?: string | null;
  shelfLifeHours?: number;
  isActive?: boolean;
}

export interface IngredientInput {
  sku: string;
  name: string;
  baseUnit: 'PCS' | 'GRAM' | 'ML';
  reorderLevel: number;
  isPerishable: boolean;
  isActive?: boolean;
}

const productColumns = {
  id: items.id,
  sku: items.sku,
  name: items.name,
  baseUnit: items.baseUnit,
  isActive: items.isActive,
  categoryId: products.categoryId,
  categoryName: categories.name,
  sellingPrice: products.sellingPrice,
  taxRateBp: products.taxRateBp,
  barcode: products.barcode,
  imageUrl: products.imageUrl,
  shelfLifeHours: products.shelfLifeHours,
  updatedAt: items.updatedAt,
};

@Injectable()
export class CatalogService {
  constructor(@Inject(DB) private readonly db: Database) {}

  /* ---------------- categories */

  listCategories(includeInactive: boolean) {
    const q = this.db.select().from(categories);
    return (includeInactive ? q : q.where(eq(categories.isActive, true))).orderBy(asc(categories.name));
  }

  async createCategory(actor: Actor, name: string) {
    return this.db.transaction(async (tx) => {
      const [c] = await tx.insert(categories).values({ name }).returning();
      await audit(tx, actor, { action: 'CATEGORY_CREATED', entityType: 'category', entityId: c.id, after: c });
      return c;
    });
  }

  async updateCategory(actor: Actor, id: string, input: { name?: string; isActive?: boolean }) {
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(categories).where(eq(categories.id, id));
      if (!before) throw notFound('Category');
      const [after] = await tx.update(categories).set(input).where(eq(categories.id, id)).returning();
      await audit(tx, actor, { action: 'CATEGORY_UPDATED', entityType: 'category', entityId: id, before, after });
      return after;
    });
  }

  /* ---------------- products */

  /** Product list; with outletId, includes the stock on hand at that outlet (for the POS). */
  async listProducts(actor: Actor, f: { q?: string; categoryId?: string; outletId?: string; includeInactive: boolean }) {
    if (f.outletId) assertOutletAccess(actor, f.outletId);
    const conds: SQL[] = [];
    if (!f.includeInactive) conds.push(eq(items.isActive, true));
    if (f.categoryId) conds.push(eq(products.categoryId, f.categoryId));
    if (f.q) conds.push(or(ilike(items.name, `%${f.q}%`), ilike(items.sku, `%${f.q}%`), eq(products.barcode, f.q))!);
    return this.db
      .select({
        ...productColumns,
        stock: f.outletId ? sql<number>`coalesce(${stockBalances.quantity}, 0)::int` : sql<null>`null`,
      })
      .from(products)
      .innerJoin(items, eq(items.id, products.itemId))
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .leftJoin(stockBalances, f.outletId ? and(eq(stockBalances.itemId, items.id), eq(stockBalances.outletId, f.outletId)) : sql`false`)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(categories.name), asc(items.name));
  }

  async getProduct(id: string) {
    const [p] = await this.db
      .select(productColumns)
      .from(products)
      .innerJoin(items, eq(items.id, products.itemId))
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(eq(products.itemId, id));
    if (!p) throw notFound('Product');
    return p;
  }

  async createProduct(actor: Actor, input: ProductInput) {
    return this.db.transaction(async (tx) => {
      const [item] = await tx
        .insert(items)
        .values({ type: 'PRODUCT', sku: input.sku, name: input.name, baseUnit: input.baseUnit, isActive: input.isActive ?? true })
        .returning();
      await tx.insert(products).values({
        itemId: item.id,
        categoryId: input.categoryId,
        sellingPrice: input.sellingPrice,
        taxRateBp: input.taxRateBp,
        barcode: input.barcode ?? null,
        imageUrl: input.imageUrl ?? null,
        shelfLifeHours: input.shelfLifeHours ?? null,
      });
      await audit(tx, actor, { action: 'PRODUCT_CREATED', entityType: 'product', entityId: item.id, after: input });
      return { id: item.id };
    }).then((r) => this.getProduct(r.id));
  }

  /** Price changes apply to new bills only; existing bills keep the price stored on each line. */
  async updateProduct(actor: Actor, id: string, input: Partial<ProductInput>) {
    const before = await this.getProduct(id);
    await this.db.transaction(async (tx) => {
      await tx
        .update(items)
        .set({ sku: input.sku, name: input.name, baseUnit: input.baseUnit, isActive: input.isActive, updatedAt: new Date() })
        .where(eq(items.id, id));
      const productPatch = {
        categoryId: input.categoryId,
        sellingPrice: input.sellingPrice,
        taxRateBp: input.taxRateBp,
        barcode: input.barcode,
        imageUrl: input.imageUrl,
        shelfLifeHours: input.shelfLifeHours,
      };
      if (Object.values(productPatch).some((v) => v !== undefined)) {
        await tx.update(products).set(productPatch).where(eq(products.itemId, id));
      }
      await audit(tx, actor, { action: 'PRODUCT_UPDATED', entityType: 'product', entityId: id, before, after: input });
    });
    return this.getProduct(id);
  }

  /* ---------------- ingredients */

  listIngredients(f: { q?: string; includeInactive: boolean }) {
    const conds: SQL[] = [];
    if (!f.includeInactive) conds.push(eq(items.isActive, true));
    if (f.q) conds.push(or(ilike(items.name, `%${f.q}%`), ilike(items.sku, `%${f.q}%`))!);
    return this.db
      .select({
        id: items.id,
        sku: items.sku,
        name: items.name,
        baseUnit: items.baseUnit,
        isActive: items.isActive,
        reorderLevel: ingredients.reorderLevel,
        isPerishable: ingredients.isPerishable,
        totalStock: sql<number>`coalesce((select sum(quantity) from stock_balances sb where sb.item_id = ${items.id}), 0)::int`,
      })
      .from(ingredients)
      .innerJoin(items, eq(items.id, ingredients.itemId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(items.name));
  }

  async createIngredient(actor: Actor, input: IngredientInput) {
    return this.db.transaction(async (tx) => {
      const [item] = await tx
        .insert(items)
        .values({ type: 'INGREDIENT', sku: input.sku, name: input.name, baseUnit: input.baseUnit, isActive: input.isActive ?? true })
        .returning();
      await tx.insert(ingredients).values({ itemId: item.id, reorderLevel: input.reorderLevel, isPerishable: input.isPerishable });
      await audit(tx, actor, { action: 'INGREDIENT_CREATED', entityType: 'ingredient', entityId: item.id, after: input });
      return { id: item.id, ...input };
    });
  }

  async updateIngredient(actor: Actor, id: string, input: Partial<IngredientInput>) {
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(ingredients).innerJoin(items, eq(items.id, ingredients.itemId)).where(eq(ingredients.itemId, id));
      if (!before) throw notFound('Ingredient');
      await tx
        .update(items)
        .set({ sku: input.sku, name: input.name, baseUnit: input.baseUnit, isActive: input.isActive, updatedAt: new Date() })
        .where(eq(items.id, id));
      if (input.reorderLevel !== undefined || input.isPerishable !== undefined) {
        await tx.update(ingredients).set({ reorderLevel: input.reorderLevel, isPerishable: input.isPerishable }).where(eq(ingredients.itemId, id));
      }
      await audit(tx, actor, { action: 'INGREDIENT_UPDATED', entityType: 'ingredient', entityId: id, before, after: input });
      return { id, ...input };
    });
  }
}
