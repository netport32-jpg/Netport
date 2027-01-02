import { createHash } from 'node:crypto';
import { periodMs, type Validity } from '../../billing/period';
import { timeValue } from '../../compensation/compensation-rules';
import type { BulkAction, BulkParams, BulkValues, CustomerStatus, SuspensionReason } from '../../database/schema';
import { planExtension } from '../control/extensions';

/** The most customers one change may touch. */
export const BULK_MAX = 500;
/** More than this many customers needs a second person. */
export const BULK_ALONE = 50;
export const BULK_UNDO_HOURS = 24;
export const BULK_APPROVAL_HOURS = 72;

/** What each action needs besides "Change many customers at once": the same permission as doing it to one. */
export const BULK_NEEDS: Record<BulkAction, string> = {
  plan: 'customers.edit',
  area: 'customers.edit',
  expiry: 'customers.extend',
  suspend: 'customers.suspend',
  reactivate: 'customers.suspend',
  message: 'broadcasts.send',
};

export interface PlanFacts {
  id: string;
  name: string;
  kind: string;
  price: number;
  validity: Validity;
}

/** One customer as they are now. */
export interface BulkFacts {
  status: CustomerStatus;
  area: string | null;
  suspensionReason: SuspensionReason | null;
  suspensionNote: string | null;
  suspendedAt: Date | null;
  phone: string;
  sub: { status: string; expiresAt: Date | null; plan: PlanFacts; bookedPlanId: string | null } | null;
}

export type Verdict = { before: BulkValues; skip: string } | { before: BulkValues; after: BulkValues; moneyKes: number };

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const perDay = (p: PlanFacts, now: Date) => p.price / (periodMs(now, p.validity) / 86_400_000);

/** What the action would do to this customer, or why it leaves them alone. No side effects: the preview and the worker both ask this. */
export function judge(p: BulkParams, c: BulkFacts, target: PlanFacts | null, now = new Date()): Verdict {
  const live = c.sub?.status === 'active' && !!c.sub.expiresAt && c.sub.expiresAt > now;
  switch (p.action) {
    case 'area': {
      const before = { area: c.area };
      if ((c.area ?? '').trim() === p.area.trim()) return { before, skip: 'Already in this area' };
      return { before, after: { area: p.area.trim() }, moneyKes: 0 };
    }
    case 'message':
      if (!p.inApp && p.sms && !/^\d{9,15}$/.test(c.phone)) return { before: {}, skip: 'No phone number to send to' };
      return { before: {}, after: {}, moneyKes: 0 };
    case 'suspend': {
      const before = { status: c.status, subStatus: c.sub?.status ?? null, expiresAt: iso(c.sub?.expiresAt), suspensionReason: c.suspensionReason, suspensionNote: c.suspensionNote };
      if (c.status === 'suspended') return { before, skip: 'Already suspended' };
      return { before, after: { status: 'suspended', suspensionReason: p.why }, moneyKes: 0 };
    }
    case 'reactivate': {
      const before = { status: c.status, subStatus: c.sub?.status ?? null, expiresAt: iso(c.sub?.expiresAt), suspensionReason: c.suspensionReason, suspensionNote: c.suspensionNote };
      if (c.status !== 'suspended') return { before, skip: 'Not suspended' };
      if (c.sub?.status !== 'paused' && !(c.sub?.expiresAt && c.sub.expiresAt > now)) return { before, skip: 'No paid time left: they need to pay first' };
      return { before, after: { status: 'active', suspensionReason: null }, moneyKes: 0 };
    }
    case 'expiry': {
      const before = { expiresAt: iso(c.sub?.expiresAt), subStatus: c.sub?.status ?? null, status: c.status };
      if (!c.sub) return { before, skip: 'No package yet' };
      if (c.sub.status === 'paused') return { before, skip: 'On a pause: resume them first' };
      if (c.sub.status === 'cancelled') return { before, skip: 'Their service was cancelled' };
      if (p.mode === 'until' && c.sub.expiresAt && c.sub.expiresAt >= new Date(p.until)) return { before, skip: 'Already paid up to that date or later' };
      try {
        const e = planExtension(p.mode === 'add' ? { amount: p.days, unit: 'days' } : { until: new Date(p.until) }, c.sub.expiresAt, now);
        return { before, after: { expiresAt: e.to.toISOString() }, moneyKes: timeValue(e.seconds, c.sub.plan, now) };
      } catch (err) {
        return { before, skip: (err as Error).message };
      }
    }
    case 'plan': {
      const before = { planId: c.sub?.plan.id ?? null, plan: c.sub?.plan.name ?? null, subStatus: c.sub?.status ?? null, expiresAt: iso(c.sub?.expiresAt) };
      if (!c.sub) return { before, skip: 'No package yet' };
      if (!target) return { before, skip: 'The new package is not on sale' };
      if (c.sub.bookedPlanId) return { before, skip: 'Already has a package change booked' };
      if (c.sub.plan.id === target.id) return { before, skip: 'Already on this package' };
      if (c.sub.plan.kind !== target.kind) return { before, skip: 'Uses a different kind of service' };
      if (c.sub.status === 'paused') return { before, skip: 'On a pause: resume them first' };
      if (c.sub.status === 'cancelled') return { before, skip: 'Their service was cancelled' };
      const after = { planId: target.id, plan: target.name };
      if (!live || p.when === 'next_renewal') return { before, after, moneyKes: 0 };
      const extra = perDay(target, now) - perDay(c.sub.plan, now);
      // Nobody loses service they paid for: a cheaper package waits for the paid days to end.
      if (extra < 0) return { before, skip: 'Has paid days on a dearer package: choose "At their next renewal"' };
      return { before, after, moneyKes: Math.ceil((extra * (c.sub.expiresAt!.getTime() - now.getTime())) / 86_400_000) };
    }
  }
}

/** True when the customer is no longer as the preview showed them. */
export function moved(seen: BulkValues, now: BulkValues): boolean {
  return (Object.keys(seen) as (keyof BulkValues)[]).some((k) => (seen[k] ?? null) !== (now[k] ?? null));
}

/** Who would be changed and from what: the page sends it back on Confirm, so nobody confirms a list that has since changed. */
export function fingerprint(p: BulkParams, rows: { customerId: string; before: BulkValues }[]): string {
  const key = [...rows].sort((a, b) => (a.customerId < b.customerId ? -1 : 1)).map((r) => [r.customerId, r.before]);
  return createHash('sha256').update(JSON.stringify([p, key])).digest('hex').slice(0, 32);
}
