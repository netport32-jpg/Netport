import type { PayWhen, RequestStatus } from '../database/schema';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Kenya has no clock changes. */
const NAIROBI = 3 * HOUR;
/** Mon-Sat, 08:00-18:00: when somebody can be expected to call back. */
const OPENS = 8 * HOUR;
const CLOSES = 18 * HOUR;

/** A tracking link stops working this long after the request is finished. */
export const LINK_LIVES_MS = 30 * DAY;
/** Most paid time that is given back for waiting for the visit. */
export const TIME_BACK_MAX_MS = 60 * DAY;
export const MAX_DAYS_AHEAD = 60;

/** Shown to people: REQ-0012. */
export const requestRef = (n: number) => `REQ-${String(n).padStart(4, '0')}`;

/** Calendar day in Nairobi, YYYY-MM-DD, `plusDays` from now. */
export const nairobiDay = (plusDays = 0, now = Date.now()) => new Date(now + NAIROBI + plusDays * DAY).toISOString().slice(0, 10);

/**
 * The moment from which `hours` working hours have passed by `now`. A request made at or before it
 * has waited that long. One date to compare with, so lists and counts can use it in SQL.
 */
export function workingCutoff(now: Date, hours: number): Date {
  let left = hours * HOUR;
  // Work on the Nairobi clock, one day at a time, backwards.
  let cursor = now.getTime() + NAIROBI;
  while (left > 0) {
    const midnight = Math.floor(cursor / DAY) * DAY;
    const sunday = new Date(midnight).getUTCDay() === 0;
    const open = midnight + OPENS;
    const end = Math.min(cursor, midnight + CLOSES);
    if (!sunday && end > open) {
      if (end - open >= left) return new Date(end - left - NAIROBI);
      left -= end - open;
    }
    cursor = midnight - 1;
  }
  return now;
}

export type StepKey = 'received' | 'contacted' | 'booked' | 'on_the_way' | 'installed' | 'paid' | 'connected';
export interface TrackingStep {
  key: StepKey;
  label: string;
  at: string | null;
  state: 'done' | 'current' | 'todo';
}

const LABEL: Record<StepKey, string> = {
  received: 'Request received',
  contacted: 'We called you',
  booked: 'Visit booked',
  on_the_way: 'Technician on the way',
  installed: 'Installed',
  paid: 'Paid',
  connected: 'Connected',
};
/** Before it has happened: a visit tomorrow must not read as "Technician on the way". */
const AHEAD: Record<StepKey, string> = {
  received: 'Request received',
  contacted: 'We will call you',
  booked: 'Choose a day for the visit',
  on_the_way: 'Technician comes to you',
  installed: 'Installation',
  paid: 'Payment',
  connected: 'Internet on',
};
const AFTER_INSTALL: StepKey[] = ['received', 'contacted', 'booked', 'on_the_way', 'installed', 'paid', 'connected'];
const BEFORE_VISIT: StepKey[] = ['received', 'contacted', 'paid', 'booked', 'on_the_way', 'installed', 'connected'];

export interface StepInput {
  status: RequestStatus;
  payWhen: PayWhen;
  createdAt: Date;
  contactedAt: Date | null;
  bookedAt: Date | null;
  enRouteAt: Date | null;
  installedAt: Date | null;
  paidAt: Date | null;
  connectedAt: Date | null;
}

/** What has happened, what is next, what is left. A closed request has no "next". */
export function trackingSteps(r: StepInput): TrackingStep[] {
  const at: Record<StepKey, Date | null> = {
    received: r.createdAt,
    contacted: r.contactedAt,
    booked: r.bookedAt,
    on_the_way: r.enRouteAt,
    installed: r.installedAt,
    paid: r.paidAt,
    connected: r.connectedAt,
  };
  const done = (k: StepKey) => !!at[k] || (k === 'on_the_way' && !!r.installedAt);
  const open = r.status !== 'cancelled' && r.status !== 'no_coverage';
  const order = r.payWhen === 'before_visit' ? BEFORE_VISIT : AFTER_INSTALL;
  const next = open ? order.find((k) => !done(k)) : undefined;
  return order.map((key) => ({ key, label: (done(key) ? LABEL : AHEAD)[key], at: at[key]?.toISOString() ?? null, state: done(key) ? 'done' : key === next ? 'current' : 'todo' }));
}

/** Friendly words for the customer. What staff wrote stays with staff. */
export function publicCloseReason(status: RequestStatus): string | null {
  if (status === 'no_coverage') return 'We do not reach your area yet. We have kept your request and will call you when we do.';
  if (status === 'cancelled') return 'This request was closed. Call us if you still want to be connected.';
  return null;
}

/**
 * Why a payment failed, in the customer's own words. M-Pesa's text is technical, and a reason that
 * staff typed stays with staff, so anything unknown gets the plain sentence.
 */
export function payFailText(status: string, reason: string | null): string {
  const r = (reason ?? '').toLowerCase();
  if (/insufficient/.test(r)) return 'There was not enough money in the M-Pesa account.';
  if (/initiator|wrong pin|invalid pin/.test(r)) return 'The M-Pesa PIN was not right.';
  if (status === 'cancelled' || /cancel/.test(r)) return 'The prompt was cancelled.';
  if (status === 'expired' || /time ?out|timed out|cannot be reached|unreachable|no response/.test(r)) return 'The prompt was not answered in time.';
  return 'You can try again.';
}

/** The package is wanted now: after the visit, or as soon as it is booked when the ISP asks for payment first. */
export function paymentWanted(r: { status: RequestStatus; payWhen: PayWhen | null; paidAt: Date | null }): boolean {
  if (r.paidAt) return false;
  return r.status === 'installed' || (r.status === 'booked' && r.payWhen === 'before_visit');
}

export function linkExpired(r: { connectedAt: Date | null; closedAt: Date | null }, now = Date.now()): boolean {
  const end = r.closedAt ?? r.connectedAt;
  return !!end && end.getTime() + LINK_LIVES_MS < now;
}

/** Paid days that ran while the customer waited for the visit, in seconds. */
export function timeBackSeconds(paidAt: Date, installedAt: Date): number {
  return Math.max(0, Math.floor(Math.min(installedAt.getTime() - paidAt.getTime(), TIME_BACK_MAX_MS) / 1000));
}

/**
 * What staff typed in the search box: a request number ("REQ-0012", "12") and the phone the way it
 * is stored, whichever way it was written (07.., +254.., 254..). Part of a number works too.
 */
export function searchTerms(raw: string): { number: number | null; phone: string | null } {
  const text = raw.trim();
  const ref = /^(?:req[-\s]?)?0*(\d{1,9})$/i.exec(text);
  const digits = /^[+\d][\d\s()-]*$/.test(text) ? text.replace(/\D/g, '') : '';
  const phone = digits.length < 3 ? null : digits.startsWith('0') ? `254${digits.slice(1)}` : digits;
  return { number: ref ? Number(ref[1]) : null, phone };
}
