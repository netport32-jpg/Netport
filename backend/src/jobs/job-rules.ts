import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { JobChecklistItem, JobPriority, JobStatus, JobType } from '../database/schema';

export const jobRef = (n: number) => `JOB-${n}`;

export const JOB_TYPE_LABEL: Record<JobType, string> = {
  install: 'Installation',
  repair: 'Repair',
  survey: 'Site survey',
  incident: 'Outage task',
  relocation: 'Relocation',
  maintenance: 'Maintenance',
  collection: 'Equipment collection',
};

/** Sensible first checklists; staff edit them per job. */
const CHECKLISTS: Record<JobType, string[]> = {
  install: ['Mount and align the antenna / CPE', 'Run and terminate the cable', 'Set up the router and Wi-Fi name', 'Speed test with the customer', 'Show the customer the app and how to pay'],
  repair: ['Find the fault', 'Fix or replace', 'Speed test with the customer'],
  survey: ['Line of sight to the mast', 'Signal reading', 'Photos of the mounting point', 'Note cable length needed'],
  incident: ['Reach the site', 'Find the cause', 'Restore power or link', 'Check the routers report again'],
  relocation: ['Remove equipment at the old place', 'Install at the new place', 'Speed test with the customer'],
  collection: ['Collect the equipment and its power adapter', 'Check the serial number', 'Note its condition'],
  maintenance: ['Check power and batteries', 'Check cables and connectors', 'Clean and secure equipment'],
};

export function defaultChecklist(type: JobType, labels?: string[]): JobChecklistItem[] {
  return (labels?.length ? labels : CHECKLISTS[type]).map((label) => ({ id: randomUUID(), label: label.trim(), done: false, doneAt: null }));
}

/** SLA by priority: when a job is due if nobody set a date. */
const SLA_HOURS: Record<JobPriority, number> = { urgent: 4, high: 24, normal: 72 };
export function defaultDue(priority: JobPriority, from = new Date()): Date {
  return new Date(from.getTime() + SLA_HOURS[priority] * 3_600_000);
}

/** Field progress only moves forward; cancelling is a manager's call and is final. */
const NEXT: Record<JobStatus, JobStatus[]> = {
  open: ['scheduled', 'en_route', 'cancelled'],
  scheduled: ['en_route', 'on_site', 'cancelled', 'open'],
  en_route: ['on_site', 'scheduled', 'cancelled'],
  on_site: ['done', 'cancelled'],
  done: [],
  cancelled: [],
};
export function canMove(from: JobStatus, to: JobStatus): boolean {
  return NEXT[from].includes(to);
}

/** Jobs at a customer's place need their sign-off (code or app) before they count as done. */
export const needsCustomerSignOff = (t: JobType, customerId: string | null) => !!customerId && t !== 'incident' && t !== 'maintenance' && t !== 'collection';

/** Visits a customer expects at home: they hear about its time and may ask for another. */
export const isHomeVisit = (t: JobType, customerId: string | null) => !!customerId && t !== 'incident' && t !== 'maintenance';

export const CONFIRM_CODE_TTL_MS = 30 * 60_000;
export const CONFIRM_MAX_ATTEMPTS = 5;

export function newConfirmCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Bound to the job so a code for one job is useless on another. */
export function hashConfirmCode(jobId: string, code: string): string {
  return createHash('sha256').update(`${jobId}:${code}`).digest('hex');
}

export function confirmCodeMatches(jobId: string, code: string, hash: string | null): boolean {
  if (!hash || !/^\d{6}$/.test(code)) return false;
  const a = Buffer.from(hashConfirmCode(jobId, code), 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** "Peter" from "Peter Mwangi": customers see a first name, not the full record. */
export const firstName = (full: string | null | undefined) => (full ?? '').trim().split(/\s+/)[0] || 'Your technician';

// ---------------------------------------------------------------- visit times

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A visit with no end is counted as this long when looking for clashes. */
export const DEFAULT_VISIT_MS = HOUR;

/** From 00:00 in Nairobi (UTC+3 all year) on that day, for so many days. Null when it is not a real date. */
export function nairobiRange(day: string, days: number): { from: Date; to: Date } | null {
  const from = new Date(`${day}T00:00:00+03:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(from.getTime()) || nairobiDayOf(from) !== day) return null;
  return { from, to: new Date(from.getTime() + days * DAY) };
}
export const nairobiDayOf = (d: Date) => new Date(d.getTime() + 3 * HOUR).toISOString().slice(0, 10);

export interface VisitTime {
  id: string;
  assigneeId: string | null;
  start: Date;
  end: Date | null;
}
export const visitEnd = (v: Pick<VisitTime, 'start' | 'end'>) => (v.end && v.end > v.start ? v.end : new Date(v.start.getTime() + DEFAULT_VISIT_MS));

/** Visits of one technician that overlap, by visit. One ending when the next starts is not a clash. */
export function findClashes(visits: VisitTime[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (a: string, b: string) => out.set(a, [...(out.get(a) ?? []), b]);
  const sorted = visits.filter((v) => v.assigneeId).sort((a, b) => a.start.getTime() - b.start.getTime());
  for (let i = 0; i < sorted.length; i++) {
    const end = visitEnd(sorted[i]);
    for (let k = i + 1; k < sorted.length && sorted[k].start < end; k++) {
      if (sorted[k].assigneeId !== sorted[i].assigneeId) continue;
      add(sorted[i].id, sorted[k].id);
      add(sorted[k].id, sorted[i].id);
    }
  }
  return out;
}

/** "Tue, 5 Jan, 14:00 to 16:00", as people in Kenya read it. */
export function visitWords(start: Date, end: Date | null): string {
  const day = start.toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', day: 'numeric', month: 'short' });
  const time = (d: Date) => d.toLocaleTimeString('en-GB', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit' });
  if (!end) return `${day}, ${time(start)}`;
  return nairobiDayOf(start) === nairobiDayOf(end) ? `${day}, ${time(start)} to ${time(end)}` : `${day}, ${time(start)} to ${visitWords(end, null)}`;
}

export const ASK_NOTICE_MS = HOUR;
const ASK_AHEAD_MS = 60 * DAY;
const ASK_LONGEST_MS = 12 * HOUR;

/** Why a customer cannot ask for this time, or null when they can. */
export function askProblem(start: Date, end: Date, now = new Date()): string | null {
  const ahead = start.getTime() - now.getTime();
  if (ahead < ASK_NOTICE_MS) return 'Pick a time at least one hour from now';
  if (ahead > ASK_AHEAD_MS) return 'Pick a day in the next 60 days';
  if (end <= start) return 'The end must be after the start';
  if (end.getTime() - start.getTime() > ASK_LONGEST_MS) return 'Pick one part of a day';
  return null;
}
