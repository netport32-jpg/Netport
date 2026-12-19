import type { CookieOptions, Response } from 'express';
import { env } from '../config/env';
import type { IssuedSession, SessionPayload } from './session.service';

export const REFRESH_COOKIE = 'np_rt';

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

/** Sets the httpOnly refresh cookie and returns the body for any login endpoint. */
export function respondWithSession(res: Response, issued: IssuedSession): SessionPayload {
  res.cookie(REFRESH_COOKIE, issued.refreshToken, cookieOptions(issued.refreshExpiresAt.getTime() - Date.now()));
  return issued.payload;
}
