import { describe, expect, it } from 'vitest';
import { cartReducer, cartTotals, lineTax, overStock, quickCash, type CartLine, type CartProduct } from '../lib/cart';
// The POS preview must match what the server charges, so test against the server's own function.
import { computeBill } from '../../../backend/src/modules/sales/pricing';

const bread: CartProduct = { id: 'b', name: 'Bread', sellingPrice: 8000, taxRateBp: 0, stock: 3 };
const cake: CartProduct = { id: 'c', name: 'Cake', sellingPrice: 123_45, taxRateBp: 1300, stock: null };

describe('cartReducer', () => {
  it('adds, increments, sets quantity and removes', () => {
    let s: CartLine[] = [];
    s = cartReducer(s, { type: 'add', product: bread });
    s = cartReducer(s, { type: 'add', product: bread });
    expect(s).toHaveLength(1);
    expect(s[0].quantity).toBe(2);
    s = cartReducer(s, { type: 'setQty', productId: 'b', quantity: 5 });
    expect(s[0].quantity).toBe(5);
    s = cartReducer(s, { type: 'setQty', productId: 'b', quantity: 0 });
    expect(s).toHaveLength(0);
  });

  it('caps a discount at the line amount and shrinks it when quantity drops', () => {
    let s = cartReducer([], { type: 'add', product: bread });
    s = cartReducer(s, { type: 'setQty', productId: 'b', quantity: 2 });
    s = cartReducer(s, { type: 'setDiscount', productId: 'b', discountAmount: 999_999 });
    expect(s[0].discountAmount).toBe(16000);
    s = cartReducer(s, { type: 'setQty', productId: 'b', quantity: 1 });
    expect(s[0].discountAmount).toBe(8000);
    s = cartReducer(s, { type: 'setDiscount', productId: 'b', discountAmount: -50 });
    expect(s[0].discountAmount).toBe(0);
  });

  it('flags lines that exceed stock on hand', () => {
    const s = cartReducer(cartReducer([], { type: 'add', product: bread }), { type: 'setQty', productId: 'b', quantity: 4 });
    expect(overStock(s).map((l) => l.product.id)).toEqual(['b']);
    expect(overStock(cartReducer([], { type: 'add', product: cake }))).toEqual([]);
  });
});

describe('cart totals match the server pricing', () => {
  const cases: [number, number, number, number][] = [
    // quantity, unitPrice, discount, taxBp
    [1, 8000, 0, 0],
    [3, 12345, 0, 1300],
    [7, 333, 101, 1300],
    [2, 999, 1998, 1300],
    [1, 1, 0, 1300],
    [5, 2500, 250, 500],
  ];
  it.each(cases)('qty %i × %i − %i @ %ibp', (quantity, unitPrice, discountAmount, taxRateBp) => {
    const line: CartLine = { product: { id: 'x', name: 'x', sellingPrice: unitPrice, taxRateBp, stock: null }, quantity, discountAmount };
    const server = computeBill([{ quantity, unitPrice, discountAmount, taxRateBp }]);
    expect(cartTotals([line])).toMatchObject({ subtotal: server.subtotal, discountTotal: server.discountTotal, taxTotal: server.taxTotal, grandTotal: server.grandTotal });
    expect(lineTax(quantity * unitPrice, discountAmount, taxRateBp)).toBe(server.lines[0].taxAmount);
  });

  it('sums several lines', () => {
    const lines: CartLine[] = [
      { product: bread, quantity: 2, discountAmount: 500 },
      { product: cake, quantity: 1, discountAmount: 0 },
    ];
    const server = computeBill(lines.map((l) => ({ quantity: l.quantity, unitPrice: l.product.sellingPrice, discountAmount: l.discountAmount, taxRateBp: l.product.taxRateBp })));
    expect(cartTotals(lines).grandTotal).toBe(server.grandTotal);
    expect(cartTotals(lines).itemCount).toBe(3);
  });
});

describe('quickCash', () => {
  it('offers the exact amount first then round notes, all ≥ total', () => {
    const opts = quickCash(43_250); // Rs 432.50
    expect(opts[0]).toBe(43_300);
    expect(opts).toContain(45_000);
    expect(opts).toContain(50_000);
    expect(opts.every((o) => o >= 43_250)).toBe(true);
    expect(new Set(opts).size).toBe(opts.length);
  });
});
