import { env } from '../config/env';

/**
 * Some providers refuse a payment without an email. Customers are never asked for one: those we
 * hold no email for get an address made from their account number, on a domain NetPort owns.
 * Payments are matched by our reference, never by this address.
 */
export function standInEmail(accountNumber: string, ispSlug: string): string {
  const clean = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
  const local = [clean(accountNumber), clean(ispSlug)].filter(Boolean).join('.').slice(0, 64).replace(/\.$/, '');
  return `${local || 'customer'}@${env.PAYSTACK_PLACEHOLDER_EMAIL_DOMAIN}`;
}

/**
 * Sends with the email we hold, or `instead` when there is none. If the provider refuses the one we
 * hold because it is badly typed, tries once more with `instead`.
 */
export async function withPayerEmail<E extends string | null, T>(held: string | null | undefined, instead: E, send: (email: string | E) => Promise<T>): Promise<T> {
  const own = held?.trim();
  if (!own) return send(instead);
  try {
    return await send(own);
  } catch (err) {
    if (!/e-?mail/i.test((err as Error).message ?? '')) throw err;
    return send(instead);
  }
}
