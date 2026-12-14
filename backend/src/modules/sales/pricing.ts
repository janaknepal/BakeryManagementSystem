import type { PaymentMethodValue } from '../../common/payment-methods';
import { badRequest } from '../../common/errors';

/* Pure money calculations (integer minor units). Unit-tested in test/unit/pricing.spec.ts. */

export interface LineInput {
  quantity: number;
  unitPrice: number;
  discountAmount: number;
  taxRateBp: number; // basis points: 1300 = 13%
}

export interface LineResult extends LineInput {
  gross: number;
  taxAmount: number;
  lineTotal: number;
}

/** Tax is calculated on the discounted amount and rounded half-up to the minor unit. */
export function computeLine(l: LineInput): LineResult {
  const gross = l.quantity * l.unitPrice;
  if (l.discountAmount < 0 || l.discountAmount > gross) throw badRequest('Discount cannot exceed the line amount.');
  const taxable = gross - l.discountAmount;
  const taxAmount = Math.floor((taxable * l.taxRateBp + 5000) / 10000);
  return { ...l, gross, taxAmount, lineTotal: taxable + taxAmount };
}

export interface BillTotals {
  lines: LineResult[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
}

export function computeBill(lines: LineInput[]): BillTotals {
  const computed = lines.map(computeLine);
  const subtotal = computed.reduce((s, l) => s + l.gross, 0);
  const discountTotal = computed.reduce((s, l) => s + l.discountAmount, 0);
  const taxTotal = computed.reduce((s, l) => s + l.taxAmount, 0);
  return { lines: computed, subtotal, discountTotal, taxTotal, grandTotal: subtotal - discountTotal + taxTotal };
}

export type Method = PaymentMethodValue;
export interface TenderInput {
  method: Method;
  amount: number;
  reference?: string;
}

/**
 * Applies tendered payments to a bill. Non-cash payments must not exceed the total (they
 * cannot give change); cash covers the remainder and any excess cash is returned as change.
 */
export function allocatePayments(grandTotal: number, tenders: TenderInput[]): { applied: TenderInput[]; changeDue: number } {
  if (tenders.some((t) => !Number.isInteger(t.amount) || t.amount <= 0)) throw badRequest('Payment amounts must be positive.');
  const nonCash = tenders.filter((t) => t.method !== 'CASH');
  const nonCashTotal = nonCash.reduce((s, t) => s + t.amount, 0);
  const cashTendered = tenders.filter((t) => t.method === 'CASH').reduce((s, t) => s + t.amount, 0);
  if (nonCashTotal > grandTotal) throw badRequest('Card / wallet / bank payments exceed the bill total.');
  const cashNeeded = grandTotal - nonCashTotal;
  if (cashTendered < cashNeeded) {
    throw badRequest(`Payment is short by ${cashNeeded - cashTendered}.`, { due: grandTotal, paid: nonCashTotal + cashTendered });
  }
  const applied: TenderInput[] = [...nonCash];
  if (cashNeeded > 0) applied.push({ method: 'CASH', amount: cashNeeded });
  return { applied, changeDue: cashTendered - cashNeeded };
}
