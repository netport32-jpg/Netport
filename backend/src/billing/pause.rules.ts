const DAY = 86_400_000;

/** A pause freezes the days left: on resume, the time spent paused is added to the expiry. */
export function resumedExpiry(expiresAt: Date, pausedAt: Date, now: Date): Date {
  return new Date(expiresAt.getTime() + Math.max(0, now.getTime() - pausedAt.getTime()));
}

export interface PauseRules {
  maxDays: number;
  perYear: number;
}

/** Why a subscriber may not pause now, or null when they may. */
export function pauseRefusal(
  input: { status: string; expiresAt: Date | null; days: number; pausesThisYear: number; bySubscriber: boolean },
  rules: PauseRules,
  now: Date,
): { code: string; message: string } | null {
  if (input.status === 'paused') return { code: 'ALREADY_PAUSED', message: 'The plan is already paused' };
  if (input.status !== 'active' || !input.expiresAt || input.expiresAt.getTime() - now.getTime() < DAY) {
    return { code: 'NOTHING_TO_PAUSE', message: 'Only an active plan with at least a day left can be paused' };
  }
  const max = input.bySubscriber ? rules.maxDays : 90;
  if (input.days < 1 || input.days > max) return { code: 'PAUSE_TOO_LONG', message: `A pause can be 1 to ${max} days` };
  if (input.bySubscriber && input.pausesThisYear >= rules.perYear) {
    return { code: 'PAUSE_LIMIT', message: `You can pause ${rules.perYear} time${rules.perYear === 1 ? '' : 's'} a year. Contact support for more.` };
  }
  return null;
}
