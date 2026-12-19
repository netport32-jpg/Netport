import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import type { PrincipalType } from '../database/schema';
import { unauthorized } from '../common/errors';

export interface AccessClaims {
  sub: string;
  typ: PrincipalType;
  /** Tenant id for staff and subscribers. Authoritative tenant for every authenticated call. */
  tid?: string;
  /** Session (refresh-token family member) id, used for revocation checks. */
  sid: string;
}

const ISSUER = 'netport';
const AUDIENCE = 'netport-api';

/** `ttlSeconds` is longer only for support sessions, which have no refresh token (the grant is re-checked per request). */
export function signAccessToken(claims: AccessClaims, ttlSeconds: number = env.JWT_ACCESS_TTL_SECONDS): { token: string; expiresAt: Date } {
  const token = jwt.sign(claims, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    expiresIn: ttlSeconds,
    issuer: ISSUER,
    audience: AUDIENCE,
  });
  return { token, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
}

export function verifyAccessToken(token: string): AccessClaims {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    }) as jwt.JwtPayload & AccessClaims;
    if (!decoded.sub || !decoded.typ || !decoded.sid) throw new Error('malformed');
    if (decoded.typ !== 'platform_owner' && !decoded.tid) throw new Error('missing tenant');
    return { sub: decoded.sub, typ: decoded.typ, tid: decoded.tid, sid: decoded.sid };
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw unauthorized('Session expired', 'TOKEN_EXPIRED');
    throw unauthorized('Invalid access token', 'INVALID_TOKEN');
  }
}
