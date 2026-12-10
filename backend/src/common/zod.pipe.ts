import { PipeTransform } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from './errors';

/** Validates and normalises a request body / query with a zod schema. Unknown keys are stripped. */
export class ZodPipe<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value ?? {});
    if (!result.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Some fields are missing or invalid.',
        result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return result.data;
  }
}

/* Reusable field schemas */
export const zId = z.uuid({ version: 'v4', message: 'Must be a valid id' });
export const zMoney = z.number().int('Use whole minor units (paisa)').min(0).max(100_000_000);
export const zPositiveMoney = z.number().int('Use whole minor units (paisa)').min(1).max(100_000_000);
export const zQty = z.number().int('Quantity must be a whole number in the base unit').min(1).max(10_000_000);
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const zText = (max: number) => z.string().trim().min(1).max(max);
export const zOptText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v ? v : undefined))
    .optional();
export const zPage = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export const zBool = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => v === true || v === 'true');
