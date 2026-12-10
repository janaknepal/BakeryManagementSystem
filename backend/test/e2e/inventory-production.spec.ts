import { eq } from 'drizzle-orm';
import { stockMovements } from '../../src/db/schema';
import { findLedgerMismatches } from '../../src/modules/inventory/stock-ledger';
import { Harness } from '../helpers/harness';

describe('Products, inventory and production', () => {
  let h: Harness;
  let owner: string;
  let cashier: string;
  let MAIN: string;
  let SO: string;

  beforeAll(async () => {
    h = await Harness.start();
    owner = await h.ownerToken();
    cashier = await h.cashierToken();
    MAIN = h.seed.outlets.main;
    SO = h.seed.outlets.branch;
  });
  afterAll(async () => {
    expect(await findLedgerMismatches(h.db)).toEqual([]); // ledger and balances always agree
    await h.stop();
  });

  describe('products', () => {
    it('owner adds, lists and updates a product; price change is audited', async () => {
      const c = await h.api('POST', '/products', {
        token: owner,
        body: { sku: 'cak-red-velvet', name: 'Red Velvet Slice', categoryId: h.seed.categories.Cakes, sellingPrice: 15000, taxRateBp: 1300 },
      });
      expect(c.status).toBe(201);
      expect(c.body.sku).toBe('CAK-RED-VELVET');
      const u = await h.api('PATCH', `/products/${c.body.id}`, { token: owner, body: { sellingPrice: 16000 } });
      expect(u.body.sellingPrice).toBe(16000);
      expect(u.body.taxRateBp).toBe(1300); // PATCH does not reset other fields
      const audit = await h.api('GET', `/audit-logs?entityType=product&entityId=${c.body.id}`, { token: owner });
      expect(audit.body.map((a: { action: string }) => a.action)).toEqual(['PRODUCT_UPDATED', 'PRODUCT_CREATED']);
    });

    it('rejects duplicate SKUs and invalid prices', async () => {
      const dup = await h.api('POST', '/products', { token: owner, body: { sku: 'BRD-WHITE', name: 'Another', categoryId: h.seed.categories.Breads, sellingPrice: 100 } });
      expect(dup.status).toBe(409);
      const bad = await h.api('POST', '/products', { token: owner, body: { sku: 'X1', name: 'Bad', categoryId: h.seed.categories.Breads, sellingPrice: -5 } });
      expect(bad.status).toBe(400);
      const fractional = await h.api('POST', '/products', { token: owner, body: { sku: 'X2', name: 'Bad', categoryId: h.seed.categories.Breads, sellingPrice: 10.5 } });
      expect(fractional.status).toBe(400);
    });

    it('cashier can list products with branch stock but cannot change them', async () => {
      const list = await h.api('GET', `/products?outletId=${SO}`, { token: cashier });
      expect(list.status).toBe(200);
      expect(list.body.length).toBeGreaterThan(5);
      expect(list.body[0]).toHaveProperty('stock');
      expect((await h.api('POST', '/products', { token: cashier, body: { sku: 'Z9', name: 'Hack', categoryId: h.seed.categories.Breads, sellingPrice: 1 } })).status).toBe(403);
      expect((await h.api('PATCH', `/products/${h.seed.products['BRD-WHITE']}`, { token: cashier, body: { sellingPrice: 1 } })).status).toBe(403);
    });
  });

  describe('stock adjustments', () => {
    it('owner adds opening stock; ledger records it', async () => {
      const r = await h.api('POST', '/inventory/adjustments', {
        token: owner,
        body: { outletId: MAIN, itemId: h.seed.products['PST-CHOCO'], quantityDelta: 10, reason: 'OPENING_BALANCE' },
      });
      expect(r.status).toBe(201);
      expect(r.body.balanceAfter).toBe(10);
      expect(await h.balance(MAIN, h.seed.products['PST-CHOCO'])).toBe(10);
    });

    it('records damaged and expired items with reasons (wastage)', async () => {
      const dmg = await h.api('POST', '/inventory/adjustments', { token: owner, body: { outletId: MAIN, itemId: h.seed.products['PST-CHOCO'], quantityDelta: -2, reason: 'DAMAGED', note: 'Dropped tray' } });
      const exp = await h.api('POST', '/inventory/adjustments', { token: owner, body: { outletId: MAIN, itemId: h.seed.products['PST-CHOCO'], quantityDelta: -1, reason: 'EXPIRED' } });
      expect([dmg.status, exp.status]).toEqual([201, 201]);
      expect(await h.balance(MAIN, h.seed.products['PST-CHOCO'])).toBe(7);
      const list = await h.api('GET', `/inventory/adjustments?outletId=${MAIN}`, { token: owner });
      expect(list.body.slice(0, 2).map((a: { reason: string }) => a.reason)).toEqual(['EXPIRED', 'DAMAGED']);
    });

    it('prevents negative inventory', async () => {
      const r = await h.api('POST', '/inventory/adjustments', { token: owner, body: { outletId: MAIN, itemId: h.seed.products['PST-CHOCO'], quantityDelta: -100, reason: 'DAMAGED' } });
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('INSUFFICIENT_STOCK');
      expect(r.body.error.details.available).toBe(7);
      expect(await h.balance(MAIN, h.seed.products['PST-CHOCO'])).toBe(7);
    });

    it('requires a note for COUNT_CORRECTION / OTHER / THEFT_LOSS', async () => {
      const r = await h.api('POST', '/inventory/adjustments', { token: owner, body: { outletId: MAIN, itemId: h.seed.products['PST-CHOCO'], quantityDelta: -1, reason: 'OTHER' } });
      expect(r.status).toBe(400);
    });

    it('cashier: only reductions, only at own outlet, only products', async () => {
      const inc = await h.api('POST', '/inventory/adjustments', { token: cashier, body: { outletId: SO, itemId: h.seed.products['BRD-WHITE'], quantityDelta: 5, reason: 'COUNT_CORRECTION', note: 'x' } });
      expect(inc.status).toBe(403);
      const mainOutlet = await h.api('POST', '/inventory/adjustments', { token: cashier, body: { outletId: MAIN, itemId: h.seed.products['BRD-WHITE'], quantityDelta: -1, reason: 'DAMAGED' } });
      expect(mainOutlet.status).toBe(403);
      expect(mainOutlet.body.error.code).toBe('OUTLET_FORBIDDEN');
      const ingredient = await h.api('POST', '/inventory/adjustments', { token: cashier, body: { outletId: SO, itemId: h.seed.ingredients['ING-FLOUR'], quantityDelta: -1, reason: 'DAMAGED' } });
      expect(ingredient.status).toBe(403);
    });

    it('stock count records the variance as a correction', async () => {
      const r = await h.api('POST', '/inventory/counts', { token: owner, body: { outletId: MAIN, itemId: h.seed.products['PST-CHOCO'], countedQuantity: 6, note: 'Evening count' } });
      expect(r.body).toMatchObject({ systemQuantity: 7, countedQuantity: 6, variance: -1 });
      expect(await h.balance(MAIN, h.seed.products['PST-CHOCO'])).toBe(6);
      const same = await h.api('POST', '/inventory/counts', { token: owner, body: { outletId: MAIN, itemId: h.seed.products['PST-CHOCO'], countedQuantity: 6 } });
      expect(same.body.variance).toBe(0);
    });

    it('balances: cashier sees only branch products; owner sees both outlets and low stock', async () => {
      const c = await h.api('GET', '/inventory/balances', { token: cashier });
      expect(new Set(c.body.map((b: { outletId: string }) => b.outletId))).toEqual(new Set([SO]));
      expect(c.body.every((b: { itemType: string }) => b.itemType === 'PRODUCT')).toBe(true);
      expect((await h.api('GET', `/inventory/balances?outletId=${MAIN}`, { token: cashier })).status).toBe(403);
      const o = await h.api('GET', '/inventory/balances?lowOnly=true', { token: owner });
      expect(o.body.length).toBeGreaterThan(0);
      expect(o.body.every((b: { status: string }) => b.status !== 'OK')).toBe(true);
    });
  });

  describe('production', () => {
    it('consumes ingredients by recipe and adds finished goods atomically', async () => {
      const flourBefore = await h.balance(MAIN, h.seed.ingredients['ING-FLOUR']);
      const yeastBefore = await h.balance(MAIN, h.seed.ingredients['ING-YEAST']);
      const breadBefore = await h.balance(MAIN, h.seed.products['BRD-WHITE']);
      const r = await h.api('POST', '/production-batches', { token: owner, body: { outletId: MAIN, productItemId: h.seed.products['BRD-WHITE'], producedQuantity: 15, plannedQuantity: 15 } });
      expect(r.status).toBe(201);
      // recipe: 5000 g flour / 60 g yeast per 10 loaves -> 15 loaves = 7500 g flour, 90 g yeast
      expect(await h.balance(MAIN, h.seed.ingredients['ING-FLOUR'])).toBe(flourBefore - 7500);
      expect(await h.balance(MAIN, h.seed.ingredients['ING-YEAST'])).toBe(yeastBefore - 90);
      expect(await h.balance(MAIN, h.seed.products['BRD-WHITE'])).toBe(breadBefore + 15);
      expect(r.body.batchNo).toMatch(/^PB-MAIN-\d{4}-000001$/);
      const moves = await h.db.select().from(stockMovements).where(eq(stockMovements.referenceId, r.body.id));
      expect(moves.filter((m) => m.movementType === 'PRODUCTION_OUT')).toHaveLength(6);
      expect(moves.filter((m) => m.movementType === 'PRODUCTION_IN')).toHaveLength(1);
    });

    it('uses actual quantities when the owner overrides consumption', async () => {
      const before = await h.balance(MAIN, h.seed.ingredients['ING-FLOUR']);
      const r = await h.api('POST', '/production-batches', {
        token: owner,
        body: { outletId: MAIN, productItemId: h.seed.products['BRD-WHITE'], producedQuantity: 10, consumptionOverrides: [{ ingredientItemId: h.seed.ingredients['ING-FLOUR'], quantity: 5200 }] },
      });
      expect(r.status).toBe(201);
      expect(await h.balance(MAIN, h.seed.ingredients['ING-FLOUR'])).toBe(before - 5200);
    });

    it('fails without changing anything when an ingredient is short', async () => {
      const cream = await h.balance(MAIN, h.seed.ingredients['ING-CREAM']);
      const flour = await h.balance(MAIN, h.seed.ingredients['ING-FLOUR']);
      const cakes = await h.balance(MAIN, h.seed.products['CAK-BLACKFOREST-1LB']);
      // 300 ml cream per cake; 8000 ml available -> 40 cakes would need 12000 ml
      const r = await h.api('POST', '/production-batches', { token: owner, body: { outletId: MAIN, productItemId: h.seed.products['CAK-BLACKFOREST-1LB'], producedQuantity: 40 } });
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('INSUFFICIENT_STOCK');
      expect(await h.balance(MAIN, h.seed.ingredients['ING-CREAM'])).toBe(cream);
      expect(await h.balance(MAIN, h.seed.ingredients['ING-FLOUR'])).toBe(flour);
      expect(await h.balance(MAIN, h.seed.products['CAK-BLACKFOREST-1LB'])).toBe(cakes);
    });

    it('rejects an absurd batch size with 400 instead of overflowing (found by the HTTP smoke test)', async () => {
      const flour = await h.balance(MAIN, h.seed.ingredients['ING-FLOUR']);
      const r = await h.api('POST', '/production-batches', { token: owner, body: { outletId: MAIN, productItemId: h.seed.products['CAK-BLACKFOREST-1LB'], producedQuantity: 9_000_000 } });
      expect(r.status).toBe(400);
      expect(await h.balance(MAIN, h.seed.ingredients['ING-FLOUR'])).toBe(flour);
    });

    it('requires an active recipe and the main outlet', async () => {
      const noRecipe = await h.api('POST', '/production-batches', { token: owner, body: { outletId: MAIN, productItemId: h.seed.products['BEV-COFFEE'], producedQuantity: 1 } });
      expect(noRecipe.body.error.code).toBe('NO_RECIPE');
      const branch = await h.api('POST', '/production-batches', { token: owner, body: { outletId: SO, productItemId: h.seed.products['BRD-WHITE'], producedQuantity: 1 } });
      expect(branch.status).toBe(400);
    });

    it('saving a recipe creates a new version and deactivates the old one', async () => {
      const r = await h.api('POST', '/recipes', {
        token: owner,
        body: { productItemId: h.seed.products['BRD-WHITE'], yieldQuantity: 10, lines: [{ ingredientItemId: h.seed.ingredients['ING-FLOUR'], quantity: 4800 }, { ingredientItemId: h.seed.ingredients['ING-YEAST'], quantity: 55 }] },
      });
      expect(r.status).toBe(201);
      expect(r.body.version).toBe(2);
      const all = await h.api('GET', `/recipes?productItemId=${h.seed.products['BRD-WHITE']}`, { token: owner });
      expect(all.body.filter((x: { isActive: boolean }) => x.isActive)).toHaveLength(1);
    });

    it('is owner-only', async () => {
      expect((await h.api('POST', '/production-batches', { token: cashier, body: { outletId: MAIN, productItemId: h.seed.products['BRD-WHITE'], producedQuantity: 1 } })).status).toBe(403);
      expect((await h.api('GET', '/ingredients', { token: cashier })).status).toBe(403);
    });

    it('purchases increase ingredient stock', async () => {
      const before = await h.balance(MAIN, h.seed.ingredients['ING-CREAM']);
      const r = await h.api('POST', '/purchases', {
        token: owner,
        body: { outletId: MAIN, supplierName: 'Dairy Co-op', lines: [{ itemId: h.seed.ingredients['ING-CREAM'], quantity: 5000, lineCost: 150000 }] },
      });
      expect(r.status).toBe(201);
      expect(r.body.totalCost).toBe(150000);
      expect(await h.balance(MAIN, h.seed.ingredients['ING-CREAM'])).toBe(before + 5000);
    });
  });

  it('reconciliation reports a consistent ledger', async () => {
    const r = await h.api('GET', '/inventory/reconciliation', { token: owner });
    expect(r.body.consistent).toBe(true);
  });
});
