import type { SupportAccessLevel } from '../database/schema';

/**
 * What NetPort support can do inside an ISP console (§7.3).
 *  - view: look, nothing else;
 *  - fix: the same, plus a short list of line repairs.
 * Never, at any level: settings, staff, roles, money, saved passwords, bulk exports. Support is
 * not a staff member, so a new write route stays closed to it until it is listed here.
 */
const VIEW_PERMISSIONS = [
  'overview.view',
  'customers.view',
  'customers.search',
  'plans.view',
  'payments.view',
  'finance.view',
  'tickets.view',
  'network.view',
  'equipment.view',
  'jobs.view',
  'campaigns.view',
  'vouchers.view',
  'analytics.view',
  'staff.view',
  'audit.view',
  'feedback.view',
  'referrals.view',
  'resellers.view',
  'access_codes.view',
  'inbox.view',
] as const;

export const supportPermissions = (level: SupportAccessLevel): ReadonlySet<string> => new Set<string>(level === 'fix' ? [...VIEW_PERMISSIONS, 'network.manage'] : VIEW_PERMISSIONS);

const ID = '[0-9a-f-]{36}';
/** POST, but they change nothing. */
const READ_ONLY_POSTS = [/^\/network\/routers\/check-config$/];
const LEAVE = /^\/support-access\/session\/leave$/;
const FIXES = [
  new RegExp(`^/network/nas/${ID}/test$`),
  new RegExp(`^/network/service-accounts/${ID}/(suspend|restore)$`),
  new RegExp(`^/customers/${ID}/sessions/${ID}/kick$`),
  new RegExp(`^/customers/${ID}/router/reboot$`),
];
/** Bulk copies of customer data and account security screens stay with the ISP. */
const BLOCKED_READS = /(^\/auth\/(?!me$))|export|\.csv$|\.pdf$|\/credentials?(\/|$)|\/removal-script$/i;

export function supportMay(level: SupportAccessLevel, method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return !BLOCKED_READS.test(path);
  if (method !== 'POST') return false;
  if (LEAVE.test(path) || READ_ONLY_POSTS.some((r) => r.test(path))) return true;
  return level === 'fix' && FIXES.some((r) => r.test(path));
}

/** Audit target of a page view: "customers" or a single record. */
export function viewedArea(path: string): { area: string; id: string | null } {
  const parts = path.split('/').filter(Boolean);
  return { area: parts.filter((p) => !/^[0-9a-f-]{36}$/i.test(p)).join('/') || 'home', id: parts.find((p) => /^[0-9a-f-]{36}$/i.test(p)) ?? null };
}
