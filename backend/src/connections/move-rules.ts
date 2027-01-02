import { createHash } from 'node:crypto';

export const moveRef = (n: number) => `MOVE-${String(n).padStart(4, '0')}`;

/** What comes back of a paid fee, in whole shillings. Rounded for the customer, never above what they paid. */
export const moveRefund = (paidKes: number, percent: number): number => Math.min(paidKes, Math.ceil((paidKes * Math.min(100, Math.max(0, percent))) / 100));

/** The same key for the same move, always: the ledger refuses a second line with it. */
export function refundKey(moveId: string): string {
  const h = createHash('sha256').update(`house-move-refund:${moveId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
