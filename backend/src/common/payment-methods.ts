import { z } from 'zod';

/**
 * Every way a bill, order or expense can be paid. Digital methods (everything except CASH) are
 * recorded manually: the cashier enters the transaction / approval reference shown by the
 * terminal or wallet app, so a digital payment is never marked as received without evidence.
 */
export const PAYMENT_METHODS = ['CASH', 'ESEWA', 'KHALTI', 'CARD', 'BANK_TRANSFER', 'WALLET'] as const;
export type PaymentMethodValue = (typeof PAYMENT_METHODS)[number];


/** One payment received from (or refunded to) a customer. */
export const zTenderShape = z.object({
  method: z.enum(PAYMENT_METHODS),
  amount: z.number().int('Use whole minor units (paisa)').min(1).max(100_000_000),
  reference: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((v) => (v ? v : undefined)),
});

/** Cash needs no reference. Every digital payment must carry the reference of the confirmed payment. */
export function requireDigitalReference(t: { method: PaymentMethodValue; reference?: string }, ctx: z.RefinementCtx) {
  if (t.method !== 'CASH' && (!t.reference || t.reference.length < 4)) {
    ctx.addIssue({ code: 'custom', path: ['reference'], message: 'Enter the transaction / approval reference from the confirmed payment (at least 4 characters)' });
  }
}

export const zTender = zTenderShape.superRefine(requireDigitalReference);
