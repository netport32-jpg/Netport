import type { SuspensionReason } from '../database/schema';

/**
 * Customers suspended for not paying may sign in, only to see what they owe and pay it.
 * Suspended for abuse or another reason, or without a recorded reason: not at all.
 */
export const BLOCKED_MESSAGE = 'Your account is suspended. Contact your provider.';
export const PAY_ONLY_MESSAGE = 'Your account is suspended until you pay. You can pay or contact your provider here.';

export function signInAccess(c: { status: string; suspensionReason: SuspensionReason | null }): 'full' | 'pay_only' | 'blocked' {
  if (c.status !== 'suspended') return 'full';
  return c.suspensionReason === 'non_payment' ? 'pay_only' : 'blocked';
}

const ID = '[0-9a-f-]{36}';
const on = (...paths: string[]) => paths.map((p) => new RegExp(`^${p}/?$`, 'i'));

/** Their whole app. Every other route, and every new one, stays closed until it is listed here. */
const READS = on(
  '/auth/me',
  '/auth/sessions',
  '/me',
  '/me/subscription',
  '/me/plan-change/quote',
  '/me/invoices',
  '/me/payments',
  '/me/credit',
  '/me/payment-instructions',
  `/me/payments/${ID}/steps`,
  `/me/payments/${ID}/receipt\\.pdf`,
  `/payments/${ID}`,
  '/plans',
  '/tenant/branding',
  '/tickets/categories',
  '/me/tickets',
  `/tickets/${ID}`,
  '/me/assistant',
);
const WRITES: Record<string, RegExp[]> = {
  POST: on(
    '/auth/password/change',
    '/auth/sessions/revoke-others',
    '/payments/initiate',
    '/payments/checkout',
    '/me/payments/claim',
    // Only answers what a voucher takes off the price.
    '/me/vouchers/quote',
    // Test mode only: the route refuses on a live server.
    `/payments/${ID}/dev-simulate`,
    '/tickets',
    `/tickets/${ID}/comments`,
    '/me/assistant/messages',
  ),
  DELETE: on(`/auth/sessions/${ID}`),
};

export function payOnlyMay(method: string, path: string): boolean {
  const list = method === 'GET' || method === 'HEAD' ? READS : (WRITES[method] ?? []);
  return list.some((r) => r.test(path));
}
