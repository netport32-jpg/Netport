import type { CookieOptions, Request, Response } from 'express';
import { env } from '../config/env';
import type { IssuedSession, SessionPayload } from './session.service';

export const REFRESH_COOKIE = 'np_rt';

/** Left in an ISP address's own cookie after signing out there, so the shared one is not picked up. */
const SIGNED_OUT = 'out';
const SIGNED_OUT_MS = 365 * 86_400_000;

/**
 * Every address shares the API's cookies, so one name for all would mean that signing in on an
 * ISP's address replaces the sign-in on NetPort's own. Each ISP's addresses have their own cookie.
 */
interface CookieNames {
  /** Where a sign-in on this address is kept. */
  own: string;
  /** Where the session sent with this request came from. */
  from: string;
}

const names = (res: Response): CookieNames =>
  (res.locals?.sessionCookies as CookieNames | undefined) ?? { own: REFRESH_COOKIE, from: REFRESH_COOKIE };

/**
 * Picks the cookie of the address asking and puts it where the rest of the API reads it
 * (`req.cookies[REFRESH_COOKIE]`). With none yet, a sign-in kept in the shared cookie still
 * counts; `SessionService.refresh` checks that it belongs to this ISP.
 */
export function selectSessionCookie(req: Request, res: Response, siteSlug: string | null | undefined): void {
  if (!siteSlug) return;
  const own = `${REFRESH_COOKIE}_${siteSlug}`;
  const cookies = req.cookies as Record<string, string | undefined>;
  const value = cookies[own];
  res.locals.sessionCookies = { own, from: value === undefined ? REFRESH_COOKIE : own } satisfies CookieNames;
  if (value !== undefined) cookies[REFRESH_COOKIE] = value === SIGNED_OUT ? undefined : value;
}

export function cookieOptions(maxAgeMs?: number): CookieOptions {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    domain: env.COOKIE_DOMAIN || undefined,
    path: '/auth',
    maxAge: maxAgeMs,
  };
}

const setSession = (res: Response, name: string, issued: IssuedSession): SessionPayload => {
  res.cookie(name, issued.refreshToken, cookieOptions(issued.refreshExpiresAt.getTime() - Date.now()));
  return issued.payload;
};

/** Sets the httpOnly refresh cookie and returns the body for any login endpoint. */
export const respondWithSession = (res: Response, issued: IssuedSession): SessionPayload => setSession(res, names(res).own, issued);

/** The same for a renewal: the new token replaces the one it came from. */
export const respondWithRenewal = (res: Response, issued: IssuedSession): SessionPayload => setSession(res, names(res).from, issued);

/** Drops a session that has ended. `signedOut`: the person chose to, on this address. */
export function dropSessionCookie(res: Response, signedOut = false): void {
  const { own, from } = names(res);
  if (from === REFRESH_COOKIE) res.clearCookie(REFRESH_COOKIE, cookieOptions());
  if (own !== REFRESH_COOKIE && (signedOut || from === own)) res.cookie(own, SIGNED_OUT, cookieOptions(SIGNED_OUT_MS));
}
