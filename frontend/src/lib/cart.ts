/*
 * POS cart state and bill preview. Mirrors the server's pricing rules (backend
 * src/modules/sales/pricing.ts) so the cashier sees the same total the server
 * will charge. The server recalculates everything from its own prices anyway.
 */

export interface CartProduct {
  id: string;
  name: string;
  sellingPrice: number;
  taxRateBp: number;
  stock: number | null;
}

export interface CartLine {
  product: CartProduct;
  quantity: number;
  discountAmount: number;
}

export type CartAction =
  | { type: 'add'; product: CartProduct }
  | { type: 'setQty'; productId: string; quantity: number }
  | { type: 'setDiscount'; productId: string; discountAmount: number }
  | { type: 'remove'; productId: string }
  | { type: 'clear' };

export function cartReducer(lines: CartLine[], action: CartAction): CartLine[] {
  switch (action.type) {
    case 'add': {
      const existing = lines.find((l) => l.product.id === action.product.id);
      if (existing) return lines.map((l) => (l === existing ? { ...l, quantity: l.quantity + 1 } : l));
      return [...lines, { product: action.product, quantity: 1, discountAmount: 0 }];
    }
    case 'setQty':
      if (action.quantity <= 0) return lines.filter((l) => l.product.id !== action.productId);
      return lines.map((l) => {
        if (l.product.id !== action.productId) return l;
        const gross = action.quantity * l.product.sellingPrice;
        return { ...l, quantity: Math.floor(action.quantity), discountAmount: Math.min(l.discountAmount, gross) };
      });
    case 'setDiscount':
      return lines.map((l) =>
        l.product.id === action.productId ? { ...l, discountAmount: Math.max(0, Math.min(Math.round(action.discountAmount), l.quantity * l.product.sellingPrice)) } : l,
      );
    case 'remove':
      return lines.filter((l) => l.product.id !== action.productId);
    case 'clear':
      return [];
  }
}

export function lineTax(gross: number, discount: number, taxRateBp: number) {
  return Math.floor(((gross - discount) * taxRateBp + 5000) / 10000);
}

export function cartTotals(lines: CartLine[]) {
  let subtotal = 0;
  let discountTotal = 0;
  let taxTotal = 0;
  for (const l of lines) {
    const gross = l.quantity * l.product.sellingPrice;
    subtotal += gross;
    discountTotal += l.discountAmount;
    taxTotal += lineTax(gross, l.discountAmount, l.product.taxRateBp);
  }
  const itemCount = lines.reduce((t, l) => t + l.quantity, 0);
  return { subtotal, discountTotal, taxTotal, grandTotal: subtotal - discountTotal + taxTotal, itemCount };
}

/** Lines whose quantity is more than the outlet has on hand. */
export const overStock = (lines: CartLine[]) => lines.filter((l) => l.product.stock !== null && l.quantity > l.product.stock);

/** Sensible quick cash amounts (exact, then next round notes). */
export function quickCash(totalMinor: number): number[] {
  const rupees = Math.ceil(totalMinor / 100);
  const options = new Set<number>([rupees]);
  for (const note of [50, 100, 500, 1000]) options.add(Math.ceil(rupees / note) * note);
  return [...options].filter((v) => v >= rupees).sort((a, b) => a - b).slice(0, 4).map((r) => r * 100);
}
