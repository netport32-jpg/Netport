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
};

/** Sensible first checklists; staff edit them per job. */
const CHECKLISTS: Record<JobType, string[]> = {
  install: ['Mount and align the antenna / CPE', 'Run and terminate the cable', 'Set up the router and Wi-Fi name', 'Speed test with the customer', 'Show the customer the app and how to pay'],
  repair: ['Find the fault', 'Fix or replace', 'Speed test with the customer'],
  survey: ['Line of sight to the mast', 'Signal reading', 'Photos of the mounting point', 'Note cable length needed'],
  incident: ['Reach the site', 'Find the cause', 'Restore power or link', 'Check the routers report again'],
  relocation: ['Remove equipment at the old place', 'Install at the new place', 'Speed test with the customer'],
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
export const needsCustomerSignOff = (t: JobType, customerId: string | null) => !!customerId && t !== 'incident' && t !== 'maintenance';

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
