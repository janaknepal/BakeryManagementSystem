import { eq } from 'drizzle-orm';
import type { Database } from './client';
import { categories, ingredients, items, outlets, products, recipeLines, recipes, stockAdjustments, userOutlets, users } from './schema';
import { Passwords } from '../common/passwords';
import { applyStockMovements } from '../modules/inventory/stock-ledger';

/**
 * Starter data for a new installation: two outlets, the owner (EMP001 / owner), one cashier (EMP002 / cashier)
 * assigned to the secondary outlet, a small catalogue with recipes and opening stock.
 * Prices are integer paisa (Rs 80 = 8000). Tax rates are 0 until the tax regime is confirmed.
 */
export interface SeedResult {
  outlets: { main: string; branch: string };
  ownerId: string;
  cashierId: string;
  products: Record<string, string>;
  ingredients: Record<string, string>;
  categories: Record<string, string>;
}

export async function seedStarterData(db: Database, opts: { ownerPassword: string; cashierPassword: string; ownerUsername?: string; passwords?: Passwords }): Promise<SeedResult> {
  const existing = await db.select({ id: users.id }).from(users).limit(1);
  if (existing.length) throw new Error('Database already has users; seed skipped.');

  const passwords = opts.passwords ?? new Passwords();
  return db.transaction(async (tx) => {
    const [main] = await tx.insert(outlets).values({ code: 'MAIN', name: 'Main Bakery', type: 'MAIN' }).returning();
    const [branch] = await tx.insert(outlets).values({ code: 'SO1', name: 'City Branch', type: 'SECONDARY' }).returning();

    const [owner] = await tx
      .insert(users)
      .values({ employeeId: 'EMP001', username: opts.ownerUsername ?? 'owner', fullName: 'Bakery Owner', role: 'OWNER', passwordHash: await passwords.encode(opts.ownerPassword) })
      .returning();
    const [cashier] = await tx
      .insert(users)
      .values({ employeeId: 'EMP002', username: 'cashier', fullName: 'Branch Cashier', role: 'CASHIER', passwordHash: await passwords.encode(opts.cashierPassword) })
      .returning();
    await tx.insert(userOutlets).values({ userId: cashier.id, outletId: branch.id });

    const cat: Record<string, string> = {};
    for (const name of ['Breads', 'Cakes', 'Pastries', 'Cookies', 'Beverages']) {
      const [c] = await tx.insert(categories).values({ name }).returning();
      cat[name] = c.id;
    }

    const ing: Record<string, string> = {};
    const ingredientDefs: [string, string, 'GRAM' | 'ML' | 'PCS', number, boolean][] = [
      ['ING-FLOUR', 'Flour (maida)', 'GRAM', 20000, false],
      ['ING-SUGAR', 'Sugar', 'GRAM', 10000, false],
      ['ING-BUTTER', 'Butter', 'GRAM', 5000, true],
      ['ING-EGG', 'Eggs', 'PCS', 60, true],
      ['ING-MILK', 'Milk', 'ML', 5000, true],
      ['ING-CREAM', 'Whipping cream', 'ML', 3000, true],
      ['ING-COCOA', 'Cocoa powder', 'GRAM', 1000, false],
      ['ING-YEAST', 'Dry yeast', 'GRAM', 500, false],
      ['ING-SALT', 'Salt', 'GRAM', 500, false],
    ];
    for (const [sku, name, baseUnit, reorderLevel, isPerishable] of ingredientDefs) {
      const [i] = await tx.insert(items).values({ type: 'INGREDIENT', sku, name, baseUnit }).returning();
      await tx.insert(ingredients).values({ itemId: i.id, reorderLevel, isPerishable });
      ing[sku] = i.id;
    }

    const prod: Record<string, string> = {};
    const productDefs: [string, string, string, number, number][] = [
      ['BRD-WHITE', 'White Bread Loaf', 'Breads', 8000, 48],
      ['BRD-BROWN', 'Brown Bread Loaf', 'Breads', 9500, 48],
      ['PST-CROISSANT', 'Butter Croissant', 'Pastries', 6000, 24],
      ['PST-CHOCO', 'Chocolate Pastry', 'Pastries', 12000, 48],
      ['CAK-BLACKFOREST-1LB', 'Black Forest Cake 1 lb', 'Cakes', 75000, 72],
      ['CAK-VANILLA-1LB', 'Vanilla Cake 1 lb', 'Cakes', 65000, 72],
      ['COK-CHOCCHIP', 'Chocolate Chip Cookie', 'Cookies', 3000, 240],
      ['BEV-COFFEE', 'Hot Coffee', 'Beverages', 10000, 1],
    ];
    for (const [sku, name, category, price, shelfLifeHours] of productDefs) {
      const [i] = await tx.insert(items).values({ type: 'PRODUCT', sku, name, baseUnit: 'PCS' }).returning();
      await tx.insert(products).values({ itemId: i.id, categoryId: cat[category], sellingPrice: price, taxRateBp: 0, shelfLifeHours });
      prod[sku] = i.id;
    }

    // Recipes (quantity of each ingredient for `yield` products).
    const recipeDefs: [string, number, [string, number][]][] = [
      ['BRD-WHITE', 10, [['ING-FLOUR', 5000], ['ING-SUGAR', 250], ['ING-YEAST', 60], ['ING-SALT', 50], ['ING-MILK', 1500], ['ING-BUTTER', 200]]],
      ['PST-CROISSANT', 24, [['ING-FLOUR', 2000], ['ING-BUTTER', 1200], ['ING-SUGAR', 200], ['ING-YEAST', 30], ['ING-MILK', 600], ['ING-EGG', 4]]],
      ['PST-CHOCO', 12, [['ING-FLOUR', 600], ['ING-SUGAR', 500], ['ING-EGG', 8], ['ING-COCOA', 150], ['ING-CREAM', 800]]],
      ['CAK-BLACKFOREST-1LB', 1, [['ING-FLOUR', 150], ['ING-SUGAR', 150], ['ING-EGG', 4], ['ING-COCOA', 40], ['ING-CREAM', 300]]],
      ['COK-CHOCCHIP', 30, [['ING-FLOUR', 1000], ['ING-BUTTER', 500], ['ING-SUGAR', 400], ['ING-EGG', 3], ['ING-COCOA', 100]]],
    ];
    for (const [sku, yieldQuantity, lines] of recipeDefs) {
      const [r] = await tx.insert(recipes).values({ productItemId: prod[sku], version: 1, yieldQuantity, createdById: owner.id }).returning();
      await tx.insert(recipeLines).values(lines.map(([ingSku, quantity]) => ({ recipeId: r.id, ingredientItemId: ing[ingSku], quantity })));
    }

    // Opening stock through the ledger (so balances and history agree from day one).
    const opening: [string, string, number][] = [
      [main.id, ing['ING-FLOUR'], 50000],
      [main.id, ing['ING-SUGAR'], 25000],
      [main.id, ing['ING-BUTTER'], 10000],
      [main.id, ing['ING-EGG'], 180],
      [main.id, ing['ING-MILK'], 20000],
      [main.id, ing['ING-CREAM'], 8000],
      [main.id, ing['ING-COCOA'], 3000],
      [main.id, ing['ING-YEAST'], 1000],
      [main.id, ing['ING-SALT'], 2000],
      [main.id, prod['BRD-WHITE'], 20],
      [main.id, prod['PST-CROISSANT'], 24],
      [main.id, prod['COK-CHOCCHIP'], 60],
      [main.id, prod['BEV-COFFEE'], 100],
    ];
    for (const [outletId, itemId, quantity] of opening) {
      const [adj] = await tx
        .insert(stockAdjustments)
        .values({ outletId, itemId, quantityDelta: quantity, reason: 'OPENING_BALANCE', note: 'Initial stock', createdById: owner.id })
        .returning();
      await applyStockMovements(tx, owner.id, [{ outletId, itemId, delta: quantity, type: 'ADJUSTMENT', referenceType: 'stock_adjustment', referenceId: adj.id, note: 'OPENING_BALANCE' }]);
    }

    return {
      outlets: { main: main.id, branch: branch.id },
      ownerId: owner.id,
      cashierId: cashier.id,
      products: prod,
      ingredients: ing,
      categories: cat,
    };
  });
}

export async function ownerExists(db: Database) {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.role, 'OWNER')).limit(1);
  return rows.length > 0;
}
