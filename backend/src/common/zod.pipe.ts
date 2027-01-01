import { PipeTransform } from '@nestjs/common';
import { z, ZodType } from 'zod';

/** Validates and strips input. Object schemas should use `.strict()` to reject unknown keys. */
export class ZodPipe<T extends ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}
  transform(value: unknown): z.infer<T> {
    return this.schema.parse(value ?? {});
  }
}

export const zBody = <T extends ZodType>(schema: T) => new ZodPipe(schema);

// ---- shared field schemas ----
export const zUuid = z.string().uuid();
export const zKes = z.coerce.number().int('Amounts are whole shillings').min(0).max(10_000_000);

/** Normalises Kenyan numbers to 2547XXXXXXXX / 2541XXXXXXXX. */
export function normalizeKePhone(input: string): string | null {
  const digits = input.replace(/[^\d]/g, '');
  let n = digits;
  if (n.startsWith('0') && n.length === 10) n = `254${n.slice(1)}`;
  else if ((n.startsWith('7') || n.startsWith('1')) && n.length === 9) n = `254${n}`;
  return /^254[17]\d{8}$/.test(n) ? n : null;
}

export const zPhone = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const n = normalizeKePhone(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid Kenyan mobile number' });
      return z.NEVER;
    }
    return n;
  });

export const zEmail = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address'));

export const zSlug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/, 'Use 3-32 lowercase letters, numbers or dashes');

/** What every new password must meet. Length for staff and known leaks: auth/password-rules.ts. */
export const zPassword = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(128)
  // A few plain words are harder to guess than a short mix, and easier to remember.
  .refine((p) => p.length >= 15 || (/[a-zA-Z]/.test(p) && /\d/.test(p)), 'Include letters and numbers, or use at least 15 characters');

/**
 * PATCH body from a create schema: every field optional and NO defaults. zod v4 still fills a
 * `.default()` inside `.partial()`, which silently reset fields the client never sent (roles,
 * ports, payment modes). Use this, never `.partial()`, for update bodies.
 */
export function zPatch<S extends z.ZodRawShape>(schema: z.ZodObject<S>) {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(schema.shape) as [string, z.ZodType][]) {
    shape[key] = (field instanceof z.ZodDefault ? (field.unwrap() as z.ZodType) : field).optional();
  }
  return z.object(shape).strict() as unknown as ReturnType<z.ZodObject<S>['partial']>;
}
