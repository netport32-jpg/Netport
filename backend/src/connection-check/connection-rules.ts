import type { PackageTimeWindow, SubscriptionStatus, SuspensionReason } from '../database/schema';
import { windowStatus } from '../radius/radius-policy';

/**
 * "Why am I offline?": one cause, taken only from what the server really knows. Old or missing
 * data never becomes a cause; it becomes "we don't know yet".
 */
export type ConnectionCause =
  | 'suspended'
  | 'paused'
  | 'payment_checking'
  | 'payment_needed'
  | 'connecting'
  | 'outside_hours'
  | 'data_used'
  | 'outage'
  | 'isp_unreachable'
  | 'online'
  | 'own_equipment'
  | 'unknown';

export type NextStep = 'pay' | 'resume' | 'wait' | 'restart' | 'support' | 'none';

export interface ConnectionFacts {
  customerStatus: string;
  suspensionReason: SuspensionReason | null;
  subscription: { status: SubscriptionStatus; expiresAt: Date | null; pausedUntil: Date | null } | null;
  /** The customer may end their own pause in the app. */
  canResume: boolean;
  /** A payment that is not credited yet. `approval`: staff must look at it. `provider`: M-Pesa has not answered. */
  waitingPayment: { kind: 'approval' | 'provider'; at: Date } | null;
  accounts: { type: 'pppoe' | 'hotspot'; status: 'active' | 'suspended' }[];
  /** The latest order to switch them on, if it has not worked (yet). */
  restore: { status: 'queued' | 'running' | 'failed'; at: Date } | null;
  /** When the current paid time started or was last renewed. */
  renewedAt: Date | null;
  plan: { timeWindow: PackageTimeWindow | null; capBytes: number | null } | null;
  usedBytes: number;
  timezone: string;
  outage: { ref: string; message: string | null; eta: Date | null } | null;
  /** The ISP router they connect through. */
  router: { lastHeartbeatAt: Date | null } | null;
  /** Their latest session. */
  session: { startedAt: Date; updatedAt: Date; stoppedAt: Date | null; cause: string | null } | null;
  /** Other customers online on that router now: proof that its session reports reach us. */
  othersOnline: number;
  /** How long this server has been up: routers could not check in while it was down. */
  serverUpSeconds: number;
}

export interface ConnectionAnswer {
  cause: ConnectionCause;
  title: string;
  text: string;
  step: NextStep;
  /** Until when to wait, or when it ends, if that is known. */
  until: string | null;
  /** What to tell the ISP. No addresses, router names or anybody else's details. */
  finding: string;
}

export const LIMITS = {
  /** A session without news for longer is not proof of being online. */
  sessionFreshMs: 15 * 60_000,
  /** Routers report a session every 5 minutes. One that just did is alive, whatever its check-in says. */
  sessionProvesRouterMs: 6 * 60_000,
  /** M-Pesa answers a prompt within minutes. */
  providerWaitMs: 10 * 60_000,
  approvalWaitMs: 7 * 86_400_000,
  /** Switching on takes a minute or two. After this, somebody has to look. */
  connectingMs: 10 * 60_000,
  /** How long a clean sign-off of their own says something about now. */
  stopTellsMs: 24 * 3_600_000,
} as const;

/** Endings that come from the customer's side of the line. */
const OWN_SIDE = new Set(['user-request', 'lost-carrier', 'lost-service', 'idle-timeout']);

const when = (d: Date, tz: string) => d.toLocaleString('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

export function explainConnection(f: ConnectionFacts, staleSeconds: number, now = new Date()): ConnectionAnswer {
  const t = now.getTime();
  const age = (d: Date) => t - d.getTime();
  const say = (cause: ConnectionCause, title: string, text: string, step: NextStep, until: Date | null = null): ConnectionAnswer => ({
    cause,
    title,
    text,
    step,
    until: until?.toISOString() ?? null,
    finding: `Connection check on ${when(now, f.timezone)}: ${title}. ${text}`,
  });

  const sub = f.subscription;
  const paid = !!sub && sub.status === 'active' && !!sub.expiresAt && sub.expiresAt > now;
  const waiting = f.waitingPayment && age(f.waitingPayment.at) < (f.waitingPayment.kind === 'approval' ? LIMITS.approvalWaitMs : LIMITS.providerWaitMs) ? f.waitingPayment : null;

  // ---- the account
  if (f.customerStatus === 'suspended') {
    if (f.suspensionReason === 'non_payment' && waiting) return checking(waiting.kind);
    return f.suspensionReason === 'non_payment'
      ? say('suspended', 'Your account is suspended', 'It was suspended because of an unpaid bill. Paying what is left switches it back on.', 'pay')
      : say('suspended', 'Your account is suspended', 'Your internet provider switched it off. Only they can switch it back on.', 'support');
  }
  if (sub?.status === 'paused') {
    const until = sub.pausedUntil && sub.pausedUntil > now ? sub.pausedUntil : null;
    return say('paused', 'Your internet is paused', `The days you have left are kept.${until ? ` It starts again on ${when(until, f.timezone)}.` : ''}`, f.canResume ? 'resume' : 'support', until);
  }

  // ---- paying
  function checking(kind: 'approval' | 'provider'): ConnectionAnswer {
    return kind === 'approval'
      ? say('payment_checking', 'Your payment is being checked', 'We have your payment and your provider still has to confirm it. Please do not pay again.', 'support')
      : say('payment_checking', 'Waiting for your payment', 'A payment was started a few minutes ago and M-Pesa has not answered yet. If you entered your PIN, do not pay again yet.', 'wait', new Date(f.waitingPayment!.at.getTime() + LIMITS.providerWaitMs));
  }
  if (!sub) return say('unknown', "We don't know yet", 'There is no package on your account, so we cannot check your line.', 'support');
  if (!paid) {
    if (waiting) return checking(waiting.kind);
    // Time left, but switched off: only staff know why.
    if (sub.status === 'suspended' && sub.expiresAt && sub.expiresAt > now) return say('suspended', 'Your package is switched off', 'You still have paid time, but your provider switched the package off. Only they can switch it back on.', 'support');
    if (!sub.expiresAt) return say('payment_needed', 'Your package has not started', 'It starts when you pay for it.', 'pay');
    return sub.status === 'cancelled'
      ? say('payment_needed', 'You have no package', 'Your last package was ended. Choose one and pay to get connected.', 'pay')
      : say('payment_needed', 'Your package has ended', `It ended on ${when(sub.expiresAt, f.timezone)}. Pay to get back online.`, 'pay');
  }

  // ---- paid: is the line switched on?
  const s = f.session;
  const live = !!s && !s.stoppedAt && age(s.updatedAt) >= 0 - 60_000 && age(s.updatedAt) < LIMITS.sessionFreshMs;
  const switchedOff = f.accounts.length > 0 && f.accounts.every((a) => a.status === 'suspended');
  // A session that began after the order shows that it worked.
  const pending = f.restore && !(live && s.startedAt > f.restore.at) ? f.restore : null;
  if (switchedOff || pending) {
    const since = pending?.at ?? f.renewedAt;
    const soon = pending?.status !== 'failed' && !!since && age(since) < LIMITS.connectingMs;
    return soon
      ? say('connecting', 'Paid, now connecting you', 'Your payment is in and your line is being switched on. This usually takes a few minutes.', 'wait', new Date(since.getTime() + LIMITS.connectingMs))
      : say('connecting', 'Paid, but not connected yet', 'Your payment is in, but switching your line on is taking longer than it should. Your provider has to look at it. Do not pay again.', 'support');
  }
  if (!live && f.plan?.timeWindow) {
    const w = f.plan.timeWindow;
    if (!windowStatus(now, f.timezone, w).inside) return say('outside_hours', 'Your package is off at this hour', `It works from ${w.start} to ${w.end} every day.`, 'wait');
  }
  if (!live && f.plan?.capBytes && f.usedBytes >= f.plan.capBytes) {
    return say('data_used', 'Your data is used up', `All the data in your package is used. A new package starts when this one ends on ${when(sub.expiresAt!, f.timezone)}, or choose another package now.`, 'pay', sub.expiresAt);
  }

  // ---- the network
  if (f.outage) {
    const eta = f.outage.eta && f.outage.eta > now ? f.outage.eta : null;
    return say('outage', 'There is a known problem in your area', `${f.outage.message?.trim() || 'Your provider is working on it.'} Nothing is wrong at your home and you do not need to report it. (${f.outage.ref})`, 'wait', eta);
  }
  const beat = f.router?.lastHeartbeatAt ?? null;
  const checksIn = !!beat && age(beat) < staleSeconds * 1000;
  const provenBySession = !!s && !s.stoppedAt && age(s.updatedAt) < LIMITS.sessionProvesRouterMs;
  if (beat && !checksIn && !provenBySession) {
    // While this server was down no router could check in.
    if (f.serverUpSeconds < staleSeconds * 2) return unknown('Our own system has just restarted and is still collecting information. Try again in a few minutes.', 'wait');
    return say('isp_unreachable', "Your provider's equipment is not answering", `The equipment that connects your area last reported on ${when(beat, f.timezone)}. The problem is on their side, not at your home.`, 'support');
  }
  if (live) return say('online', 'You are online', 'Your line is connected. If pages do not open, restart your router, then move closer to it or try another phone.', 'restart');

  // ---- their own side: only when everything before it is known to work
  const hotspot = f.accounts.length > 0 && f.accounts.every((a) => a.type === 'hotspot');
  const reportsReachUs = f.othersOnline > 0 || (!!s?.stoppedAt && age(s.stoppedAt) < LIMITS.stopTellsMs && OWN_SIDE.has((s.cause ?? '').toLowerCase()));
  if (checksIn && s?.stoppedAt && reportsReachUs) {
    return hotspot
      ? say('own_equipment', 'Your phone or computer is not signed in', `The network is working and your package is active. You were last connected until ${when(s.stoppedAt, f.timezone)}. Join the Wi-Fi again and sign in.`, 'restart')
      : say('own_equipment', 'Your router is off or not connected', `The network is working and your package is active, but your router stopped connecting on ${when(s.stoppedAt, f.timezone)}. Check its power and cable, switch it off for 10 seconds, switch it on and wait 2 minutes.`, 'restart');
  }

  return unknown('Your package is active, but we do not have enough fresh information about your line to say what is wrong.', 'support');

  function unknown(text: string, step: NextStep): ConnectionAnswer {
    return say('unknown', "We don't know yet", text, step);
  }
}
