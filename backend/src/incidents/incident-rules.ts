import type { IncidentScope, IncidentSeverity, IncidentStatus } from '../database/schema';

/**
 * Detection thresholds (§8.2). Routers report every minute (script-generator: np-heartbeat, 1m),
 * and the correlator runs every minute, so a powered-off router opens an incident within ~3 minutes.
 */
export const CORRELATE_EVERY_MS = 60_000;
/** Two missed heartbeats plus slack. */
export const HEARTBEAT_LOST_AFTER_MS = 130_000;
/** Still failing this long after detection → confirmed (pages, banners, messages). */
export const CONFIRM_AFTER_MS = 4 * 60_000;
/** Healthy again for this long → resolved automatically. */
export const CLEAR_AFTER_MS = 90_000;
/** A signal coming back this soon after an automatic resolve reopens the same incident (no flapping spam). */
export const REOPEN_WITHIN_MS = 15 * 60_000;

/** RADIUS Acct-Terminate-Cause values that mean the line dropped, not that the user left. */
export const ABNORMAL_TERMINATE_CAUSES = ['Lost-Carrier', 'Lost-Service', 'NAS-Request', 'NAS-Error', 'NAS-Reboot', 'Port-Error', 'Service-Unavailable'] as const;
export const SESSION_DROP_WINDOW_MIN = 5;
export const SESSION_DROP_MIN_COUNT = 10;
export const SESSION_DROP_MIN_SHARE = 0.3;
/** Session-drop incident clears when this share of the dropped customers is back online. */
export const SESSION_RECOVERY_SHARE = 0.8;

/** A burst of abnormal disconnects behind a router that is itself still reporting: a sector, AP or fibre cut. */
export function isSessionDrop(m: { baseline: number; activeNow: number; drops: number }): boolean {
  if (m.baseline <= 0) return false;
  return m.drops >= Math.max(SESSION_DROP_MIN_COUNT, Math.ceil(m.baseline * SESSION_DROP_MIN_SHARE)) && m.activeNow < m.baseline * 0.6;
}

export function severityFor(affected: number, customerImpact: boolean, scope: IncidentScope): IncidentSeverity {
  if (!customerImpact) return 'minor';
  if (affected >= 200 || (scope === 'site' && affected >= 50)) return 'critical';
  if (affected >= 20 || scope === 'site') return 'major';
  return 'minor';
}

/** Manual status changes staff may make. Resolved is final: a new problem is a new incident. */
const TRANSITIONS: Record<IncidentStatus, IncidentStatus[]> = {
  suspected: ['confirmed', 'mitigating', 'resolved'],
  confirmed: ['mitigating', 'resolved'],
  mitigating: ['confirmed', 'resolved'],
  resolved: [],
};
export const canMoveTo = (from: IncidentStatus, to: IncidentStatus) => from === to || TRANSITIONS[from].includes(to);

const time = (d: Date) => d.toLocaleTimeString('en-KE', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit' });

/** What subscribers read when staff haven't written their own message yet. */
export function defaultPublicMessage(i: { place: string | null; startedAt: Date; eta: Date | null }): string {
  const where = i.place ? ` in ${i.place}` : '';
  const eta = i.eta ? ` We expect it fixed by ${time(i.eta)}.` : '';
  return `We know about a problem affecting internet${where} since ${time(i.startedAt)}. Our technicians are working on it.${eta} We'll message you when it's fixed.`;
}

/** Words for a new expected time, added to the ISP's own text (the standard text already has it). */
export function newTimeWords(eta: Date, now = new Date()): string {
  const day = (d: Date) => d.toLocaleDateString('en-KE', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short' });
  return ` We now expect it fixed by ${time(eta)}${day(eta) === day(now) ? '' : ` on ${day(eta)}`}.`;
}

export function resolvedMessage(i: { startedAt: Date; resolvedAt: Date }): string {
  const mins = Math.max(1, Math.round((i.resolvedAt.getTime() - i.startedAt.getTime()) / 60_000));
  const took = mins >= 90 ? `${Math.round(mins / 60)} hours` : `${mins} minutes`;
  return `Service is back: the problem that interrupted your internet for about ${took} is fixed. Sorry for the trouble. Still offline? Restart your router.`;
}

export const incidentRef = (n: number) => `INC-${n}`;
