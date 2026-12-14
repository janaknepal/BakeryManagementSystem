import type { PaymentMethod } from './types';

/** Same list as the backend (backend/src/common/payment-methods.ts). */
export const PAYMENT_METHODS: { value: PaymentMethod; label: string; icon: string }[] = [
  { value: 'CASH', label: 'Cash', icon: '💵' },
  { value: 'ESEWA', label: 'eSewa', icon: '📱' },
  { value: 'KHALTI', label: 'Khalti', icon: '📱' },
  { value: 'CARD', label: 'Card', icon: '💳' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer', icon: '🏦' },
  { value: 'WALLET', label: 'Other wallet', icon: '📲' },
];

export const METHOD_OPTIONS = PAYMENT_METHODS.map((m) => ({ value: m.value, label: m.label }));

export const methodLabel = (m: string | null | undefined) => PAYMENT_METHODS.find((x) => x.value === m)?.label ?? (m ?? '—');

/**
 * Non-cash payments are recorded only after the cashier has seen the payment confirmed (eSewa /
 * Khalti app, card terminal slip, bank alert), so the transaction ID is required. Returns an error
 * message, or undefined when the reference is acceptable.
 */
export function referenceError(method: PaymentMethod, reference: string): string | undefined {
  if (method === 'CASH') return undefined;
  if (reference.trim().length < 4) return 'Enter the transaction ID from the confirmed payment';
  return undefined;
}
