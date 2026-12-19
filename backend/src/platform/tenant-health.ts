import type { HealthLevel, HealthReason } from '../database/schema';

/** What the score is made of; null = nothing to judge yet. */
export interface HealthSignals {
  ageDays: number;
  daysSinceStaffSeen: number | null;
  /** Last 7 days. */
  paymentsOk: number;
  paymentsFailed: number;
  routers: number;
  /** Routers that report in (API-only ones never do, so they can't be judged). */
  monitored: number;
  routersOnline: number;
  activeNow: number;
  active30dAgo: number | null;
  openTickets: number;
  overdueTickets: number;
  invoiceDaysOverdue: number | null;
}

const PENALTY: Record<HealthLevel, number> = { green: 0, amber: 15, red: 35 };

/**
 * Red means "call them this week". One red signal, or three amber ones, is enough: an average
 * would hide an ISP whose routers are all down behind good payments.
 */
export function scoreHealth(s: HealthSignals): { level: HealthLevel; score: number; reasons: HealthReason[] } {
  const reasons: HealthReason[] = [];
  const add = (key: HealthReason['key'], level: HealthLevel, message: string) => reasons.push({ key, level, message });

  const seen = s.daysSinceStaffSeen;
  if (seen === null) {
    if (s.ageDays >= 3) add('logins', 'red', 'Nobody has signed in yet');
  } else if (seen >= 14) add('logins', 'red', `No staff sign-in for ${seen} days`);
  else if (seen >= 7) add('logins', 'amber', `No staff sign-in for ${seen} days`);

  const tried = s.paymentsOk + s.paymentsFailed;
  if (tried >= 10) {
    const pct = Math.round((s.paymentsOk / tried) * 100);
    if (pct < 50) add('payments', 'red', `Only ${pct}% of payments succeed (${s.paymentsFailed} failed in 7 days)`);
    else if (pct < 75) add('payments', 'amber', `${pct}% of payments succeed`);
  }

  if (s.monitored > 0) {
    const down = s.monitored - s.routersOnline;
    if (s.routersOnline === 0) add('routers', 'red', s.monitored === 1 ? 'Their router is offline' : `All ${s.monitored} routers are offline`);
    else if (down / s.monitored >= 0.25) add('routers', 'amber', `${down} of ${s.monitored} routers are offline`);
  } else if (s.routers === 0 && s.ageDays >= 7) add('onboarding', 'amber', 'No router connected yet');

  if (s.active30dAgo !== null && s.active30dAgo >= 10) {
    const change = Math.round(((s.activeNow - s.active30dAgo) / s.active30dAgo) * 100);
    if (change <= -25) add('growth', 'red', `Active subscribers fell ${-change}% in 30 days`);
    else if (change <= -10) add('growth', 'amber', `Active subscribers fell ${-change}% in 30 days`);
  } else if (s.activeNow === 0 && s.ageDays >= 14) add('growth', 'amber', 'No active subscribers yet');

  if (s.overdueTickets >= 10 && s.overdueTickets * 2 >= s.openTickets) add('tickets', 'amber', `${s.overdueTickets} support tickets are past their target time`);

  if (s.invoiceDaysOverdue !== null && s.invoiceDaysOverdue >= 1) {
    add('billing', s.invoiceDaysOverdue >= 7 ? 'red' : 'amber', `NetPort invoice ${s.invoiceDaysOverdue} day${s.invoiceDaysOverdue === 1 ? '' : 's'} overdue`);
  }

  const reds = reasons.filter((r) => r.level === 'red').length;
  const level: HealthLevel = reds > 0 || reasons.length >= 3 ? 'red' : reasons.length > 0 ? 'amber' : 'green';
  const score = Math.max(0, 100 - reasons.reduce((n, r) => n + PENALTY[r.level], 0));
  return { level, score, reasons: reasons.sort((a, b) => PENALTY[b.level] - PENALTY[a.level]) };
}
