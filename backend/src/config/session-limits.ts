/**
 * How long a sign-in lasts. `idleMinutes`: signed out after this long without a person using it
 * (null = never). `maxMinutes`: signed out this long after signing in, whatever they do.
 * Resellers are not listed: theirs is renewed for REFRESH_TOKEN_TTL_DAYS each time it is used.
 */
export interface SessionLimit {
  idleMinutes: number | null;
  maxMinutes: number;
}

const HOUR = 60;
const DAY = 24 * HOUR;

/** Refuses limits that would lock people out or leave a sign-in open for good. */
export function checkedLimits<T extends Record<string, SessionLimit>>(limits: T): T {
  for (const [who, l] of Object.entries(limits)) {
    if (!Number.isInteger(l.maxMinutes) || l.maxMinutes < HOUR || l.maxMinutes > 90 * DAY) throw new Error(`Session limit for ${who}: the longest sign-in must be 1 hour to 90 days`);
    if (l.idleMinutes !== null && (!Number.isInteger(l.idleMinutes) || l.idleMinutes < 5 || l.idleMinutes >= l.maxMinutes)) {
      throw new Error(`Session limit for ${who}: the time without activity must be at least 5 minutes and shorter than the longest sign-in`);
    }
  }
  return limits;
}

export const SESSION_LIMITS = checkedLimits({
  platform_owner: { idleMinutes: 15, maxMinutes: 12 * HOUR },
  staff: { idleMinutes: 30, maxMinutes: 24 * HOUR },
  subscriber: { idleMinutes: null, maxMinutes: 90 * DAY },
});

export const limitFor = (type: string): SessionLimit | null => (SESSION_LIMITS as Record<string, SessionLimit>)[type] ?? null;

export interface SessionClock {
  principalType: string;
  signedInAt: Date;
  lastActivityAt: Date | null;
  /** NetPort support inside an ISP: lives exactly as long as the ISP's grant. */
  supportGrantId: string | null;
}

/** Seconds left on both clocks, with the database's time as `now`. Null = that clock does not run. */
export function timeLeft(s: SessionClock, now: Date): { idle: number | null; max: number | null } {
  const limit = s.supportGrantId ? null : limitFor(s.principalType);
  if (!limit) return { idle: null, max: null };
  const left = (from: Date, minutes: number) => Math.ceil((from.getTime() + minutes * 60_000 - now.getTime()) / 1000);
  return {
    idle: limit.idleMinutes === null || !s.lastActivityAt ? null : left(s.lastActivityAt, limit.idleMinutes),
    max: left(s.signedInAt, limit.maxMinutes),
  };
}

/** Why this sign-in is over, or null while it is not. */
export function whyOver(s: SessionClock, now: Date): 'idle' | 'max' | null {
  const { idle, max } = timeLeft(s, now);
  if (max !== null && max <= 0) return 'max';
  return idle !== null && idle <= 0 ? 'idle' : null;
}
