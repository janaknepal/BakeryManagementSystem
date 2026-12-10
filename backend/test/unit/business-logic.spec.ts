import { allocatePayments, computeBill, computeLine } from '../../src/modules/sales/pricing';
import { scaleConsumption } from '../../src/modules/production/production.service';
import { RateLimiter } from '../../src/common/rate-limiter';
import { addDays, businessDate } from '../../src/common/business-time';
import { AppError } from '../../src/common/errors';

describe('pricing', () => {
  it('computes a line with discount and tax rounded half-up', () => {
    // 3 x 1000 = 3000, discount 150 -> taxable 2850, 13% = 370.5 -> 371
    expect(computeLine({ quantity: 3, unitPrice: 1000, discountAmount: 150, taxRateBp: 1300 })).toEqual({
      quantity: 3, unitPrice: 1000, discountAmount: 150, taxRateBp: 1300, gross: 3000, taxAmount: 371, lineTotal: 3221,
    });
  });

  it('rejects a discount larger than the line', () => {
    expect(() => computeLine({ quantity: 1, unitPrice: 100, discountAmount: 101, taxRateBp: 0 })).toThrow(AppError);
  });

  it('sums a bill consistently (grand = subtotal - discount + tax)', () => {
    const b = computeBill([
      { quantity: 2, unitPrice: 8000, discountAmount: 0, taxRateBp: 0 },
      { quantity: 1, unitPrice: 12000, discountAmount: 1000, taxRateBp: 1300 },
    ]);
    expect(b.subtotal).toBe(28000);
    expect(b.discountTotal).toBe(1000);
    expect(b.taxTotal).toBe(1430);
    expect(b.grandTotal).toBe(28000 - 1000 + 1430);
  });

  it('allocates cash with change and keeps exact non-cash payments', () => {
    expect(allocatePayments(1500, [{ method: 'CASH', amount: 2000 }])).toEqual({ applied: [{ method: 'CASH', amount: 1500 }], changeDue: 500 });
    expect(allocatePayments(1500, [{ method: 'WALLET', amount: 1000, reference: 'TX1' }, { method: 'CASH', amount: 500 }])).toEqual({
      applied: [{ method: 'WALLET', amount: 1000, reference: 'TX1' }, { method: 'CASH', amount: 500 }],
      changeDue: 0,
    });
  });

  it('rejects short payment and non-cash overpayment', () => {
    expect(() => allocatePayments(1500, [{ method: 'CASH', amount: 1000 }])).toThrow(/short by 500/);
    expect(() => allocatePayments(1500, [{ method: 'CARD', amount: 2000 }])).toThrow(/exceed/);
  });
});

describe('recipe scaling', () => {
  it('scales and rounds up so consumption is never under-recorded', () => {
    expect(scaleConsumption(5000, 10, 10)).toBe(5000);
    expect(scaleConsumption(5000, 10, 3)).toBe(1500);
    expect(scaleConsumption(60, 10, 3)).toBe(18);
    expect(scaleConsumption(4, 24, 5)).toBe(1); // 0.83 eggs -> 1
  });
});

describe('rate limiter', () => {
  it('allows up to the limit per window then throws 429', () => {
    const rl = new RateLimiter();
    for (let i = 0; i < 3; i++) rl.hit('k', 3, 1000, 0);
    expect(() => rl.hit('k', 3, 1000, 10)).toThrow(expect.objectContaining({ status: 429 }));
    expect(() => rl.hit('k', 3, 1000, 1001)).not.toThrow(); // new window
  });
});

describe('business time', () => {
  it('uses the business time zone for the calendar date', () => {
    // 2026-12-10 20:00 UTC is already 2026-12-11 in Kathmandu (+05:45)
    expect(businessDate('Asia/Kathmandu', new Date('2026-12-10T20:00:00Z'))).toBe('2026-12-11');
    expect(businessDate('UTC', new Date('2026-12-10T20:00:00Z'))).toBe('2026-12-10');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});
