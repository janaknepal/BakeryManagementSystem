import { describe, expect, it } from 'vitest';
import { METHOD_OPTIONS, methodLabel, referenceError } from '../lib/payments';

describe('payment methods', () => {
  it('offers cash, eSewa, Khalti, card, bank transfer and other wallet', () => {
    expect(METHOD_OPTIONS.map((m) => m.label)).toEqual(['Cash', 'eSewa', 'Khalti', 'Card', 'Bank transfer', 'Other wallet']);
    expect(methodLabel('ESEWA')).toBe('eSewa');
    expect(methodLabel('BANK_TRANSFER')).toBe('Bank transfer');
  });
  it('requires a transaction reference for every non-cash payment', () => {
    expect(referenceError('CASH', '')).toBeUndefined();
    for (const m of ['ESEWA', 'KHALTI', 'CARD', 'BANK_TRANSFER', 'WALLET'] as const) {
      expect(referenceError(m, '')).toMatch(/transaction ID/);
      expect(referenceError(m, ' ab ')).toBeDefined();
      expect(referenceError(m, 'TX-1234')).toBeUndefined();
    }
  });
});
