/**
 * RADIUS login decision (MASTER_PLAN §4.1, decision D1). Pure: given the account, its
 * subscription and live sessions, decide what the router should do with this login.
 *
 *  - accept: full service; speed from the plan, session capped at the paid expiry;
 *  - walled: credentials are right but service lapsed. PPPoE gets the `np-expired` profile
 *    (pay page only, short session); hotspot is refused with a message so the portal shows
 *    the packages instead;
 *  - reject: unknown account, disabled, or over the device limit.
 */

import type { PackageBurst, PackageTimeWindow } from '../database/schema';

export type ServiceType = 'pppoe' | 'hotspot';

export interface PolicyPlan {
  speedMbps: number;
  uploadMbps?: number | null;
  burst?: PackageBurst | null;
  serviceProfile: string | null;
  deviceLimit: number;
  dataCapMb?: number | null;
  fupMbps?: number | null;
  timeWindow?: PackageTimeWindow | null;
  /** Adds the client to `np-no-tether`; the router sets TTL=1 towards it so re-sharing fails. */
  antiTethering?: boolean;
}

export interface PolicyInput {
  /** framedIp: the customer's static address (PPPoE), handed out only while service is live. */
  account: { type: ServiceType; status: 'active' | 'suspended'; profile: string | null; password: string; framedIp?: string | null } | null;
  customerStatus: string | null;
  subscription: { status: string; expiresAt: Date | null } | null;
  plan: PolicyPlan | null;
  /** Sessions of this account currently open on any of the tenant's routers. */
  openSessions: number;
  /** Bytes used in the current period (only needed when the plan has a data cap). */
  usedBytes?: number;
  /** Tenant timezone for time-window packages. */
  timezone?: string;
  now?: Date;
}

export type Decision =
  | { result: 'accept'; password: string; reply: Record<string, string | number>; reason: string }
  | { result: 'walled'; password: string; reply: Record<string, string | number>; reason: string }
  | { result: 'reject'; message: string; reason: string };

/** Longest single session before the router must re-ask (keeps decisions fresh). */
export const MAX_SESSION_SECONDS = 86_400;
export const WALLED_SESSION_SECONDS = 3_600;
export const INTERIM_SECONDS = 300;
export const EXPIRED_PROFILE = 'np-expired';
export const NO_TETHER_LIST = 'np-no-tether';

export const MB = 1_048_576;
const GIGAWORD = 2 ** 32;

const rate = (mbps: number) => (Number.isInteger(mbps) ? `${mbps}M` : `${Math.round(mbps * 1000)}k`);

/**
 * MikroTik rate-limit from the router's view: rx = subscriber upload, tx = subscriber download.
 * With burst: "up/down burstUp/burstDown thresholdUp/thresholdDown seconds/seconds".
 */
export function rateLimit(downMbps: number, upMbps: number = downMbps, burst?: PackageBurst | null): string {
  const baseRate = `${rate(upMbps)}/${rate(downMbps)}`;
  if (!burst) return baseRate;
  const th = (m: number) => rate((m * burst.thresholdPct) / 100);
  return `${baseRate} ${rate(burst.upMbps)}/${rate(burst.downMbps)} ${th(upMbps)}/${th(downMbps)} ${burst.seconds}/${burst.seconds}`;
}

/** Minutes since local midnight in `tz`. */
function minutesOfDay(d: Date, tz: string): number {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).split(':').map(Number);
  return h * 60 + m;
}
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Whether `now` is inside a daily window (may wrap midnight) and how long until it closes. */
export function windowStatus(now: Date, tz: string, w: PackageTimeWindow): { inside: boolean; secondsLeft: number } {
  const t = minutesOfDay(now, tz);
  const start = toMin(w.start);
  const end = toMin(w.end);
  const inside = start < end ? t >= start && t < end : t >= start || t < end;
  if (!inside) return { inside, secondsLeft: 0 };
  const minutesLeft = (end - t + 1440) % 1440 || 1440;
  return { inside, secondsLeft: minutesLeft * 60 - now.getUTCSeconds() };
}

export function decide(input: PolicyInput): Decision {
  const now = input.now ?? new Date();
  const a = input.account;
  if (!a) return { result: 'reject', message: 'Unknown account', reason: 'no_account' };

  const lapsed = (msg: string, reason: string): Decision =>
    a.type === 'pppoe'
      ? {
          result: 'walled',
          password: a.password,
          reason,
          reply: { 'Mikrotik-Group': EXPIRED_PROFILE, 'Session-Timeout': WALLED_SESSION_SECONDS, 'Acct-Interim-Interval': INTERIM_SECONDS, 'Reply-Message': msg },
        }
      : { result: 'reject', message: msg, reason };

  const sub = input.subscription;
  const live = !!sub && sub.status === 'active' && !!sub.expiresAt && sub.expiresAt > now;
  if (a.status === 'suspended' || input.customerStatus === 'suspended') return lapsed('Account suspended. Contact your provider.', 'suspended');
  if (!live || !input.plan) return lapsed('Your package has expired. Pay to reconnect.', 'expired');

  if (input.openSessions >= Math.max(1, input.plan.deviceLimit)) {
    return { result: 'reject', message: `Device limit reached (${input.plan.deviceLimit}). Disconnect another device first.`, reason: 'device_limit' };
  }

  const plan = input.plan;
  let secondsLeft = Math.floor((sub.expiresAt!.getTime() - now.getTime()) / 1000);
  if (plan.timeWindow) {
    const w = windowStatus(now, input.timezone ?? 'Africa/Nairobi', plan.timeWindow);
    if (!w.inside) return lapsed(`This package works from ${plan.timeWindow.start} to ${plan.timeWindow.end}.`, 'outside_window');
    secondsLeft = Math.min(secondsLeft, w.secondsLeft);
  }

  let rateLimitValue = rateLimit(plan.speedMbps, plan.uploadMbps ?? plan.speedMbps, plan.burst);
  let reason = 'active';
  let remainingBytes: number | null = null;
  if (plan.dataCapMb) {
    const left = plan.dataCapMb * MB - (input.usedBytes ?? 0);
    if (left > 0) remainingBytes = left;
    else if (plan.fupMbps) {
      rateLimitValue = rateLimit(plan.fupMbps);
      reason = 'fup';
    } else return lapsed('Your data bundle is used up. Buy more to reconnect.', 'data_cap');
  }

  const reply: Record<string, string | number> = {
    'Session-Timeout': Math.max(60, Math.min(secondsLeft, MAX_SESSION_SECONDS)),
    'Acct-Interim-Interval': INTERIM_SECONDS,
    'Mikrotik-Rate-Limit': rateLimitValue,
  };
  if (remainingBytes !== null) {
    // The router drops the session when this is used; the next login is decided again (FUP or pay page).
    reply['Mikrotik-Total-Limit'] = remainingBytes % GIGAWORD;
    reply['Mikrotik-Total-Limit-Gigawords'] = Math.floor(remainingBytes / GIGAWORD);
  }
  if (plan.antiTethering) reply['Mikrotik-Address-List'] = NO_TETHER_LIST;
  const profile = plan.serviceProfile ?? a.profile;
  if (profile) reply['Mikrotik-Group'] = profile;
  // Static IP only on live PPPoE: a lapsed user keeps a pool address so the pay-page redirect works.
  if (a.type === 'pppoe' && a.framedIp) reply['Framed-IP-Address'] = a.framedIp;
  return { result: 'accept', password: a.password, reply, reason };
}
