import {
  applyDecorators,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common';
import { Throttle, type ThrottlerModuleOptions } from '@nestjs/throttler';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { verifyAccessToken } from '../../auth/tokens';
import { env } from '../../config/env';
import { REFRESH_COOKIE } from '../../auth/session.cookie';

/**
 * Rate limits that work behind carrier-grade NAT. In Kenya a whole ISP, or a café, often shares
 * one public address, so "10 sign-ins a minute per IP" would lock out everyone after an outage.
 *
 *  - signed-in calls count per account;
 *  - sign-in style calls (`@ClientThrottle`) count per account or device being used at that
 *    address, plus a higher ceiling for the address, which is what stops password spraying;
 *  - everything else counts per address, and one address has an overall ceiling.
 */
const CLIENT_KEYED = 'netport:throttle-client';
const MINUTE = 60_000;
const SKIP_DEFAULT = 'THROTTLER:SKIPdefault';

/** `perClient` requests a minute for one account/device, `perAddress` for everyone behind its IP. */
export const ClientThrottle = (perClient: number, perAddress: number) =>
  applyDecorators(
    SetMetadata(CLIENT_KEYED, true),
    Throttle({
      default: { limit: perClient, ttl: MINUTE },
      address: { limit: perAddress, ttl: MINUTE },
    }),
  );

const meta = (key: string, ctx: ExecutionContext): unknown =>
  Reflect.getMetadata(key, ctx.getHandler()) ??
  Reflect.getMetadata(key, ctx.getClass());

const short = (v: string) =>
  createHash('sha256').update(v).digest('base64url').slice(0, 22);

function principalOf(req: Request): string | null {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
  try {
    return verifyAccessToken(token).sub;
  } catch {
    return null;
  }
}

/** What identifies the caller on a public route, from most to least specific. */
function clientOf(req: Request): string | null {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const query = (req.query ?? {}) as Record<string, unknown>;
  for (const v of [
    body.identifier,
    body.email,
    body.phone,
    body.mac,
    query.mac,
    body.token,
  ]) {
    if (typeof v === 'string' && v.trim()) return v.trim().toLowerCase();
  }
  return null;
}

export function trackerFor(req: Request, clientKeyed: boolean): string {
  const ip = req.ip ?? 'unknown';
  const principal = principalOf(req);
  if (principal) return `p:${principal}`;
  if (clientKeyed) {
    const cookie = (req.cookies as Record<string, string> | undefined)?.[
      REFRESH_COOKIE
    ];
    const client = clientOf(req) ?? cookie;
    if (client) return `c:${ip}:${short(client)}`;
  }
  return `ip:${ip}`;
}

export const throttlers = (): Extract<
  ThrottlerModuleOptions,
  { throttlers: unknown }
>['throttlers'] => [
  {
    name: 'default',
    ttl: MINUTE,
    // Public pages (branding, sign-in screen) are fetched by everyone behind the same address.
    limit: (ctx) =>
      principalOf(ctx.switchToHttp().getRequest<Request>())
        ? 120
        : env.THROTTLE_PUBLIC_PER_MINUTE,
    getTracker: (req, ctx) =>
      trackerFor(req as Request, meta(CLIENT_KEYED, ctx) === true),
  },
  {
    name: 'address',
    ttl: MINUTE,
    limit: env.THROTTLE_ADDRESS_PER_MINUTE,
    getTracker: (req) => (req as Request).ip ?? 'unknown',
    // One bucket per address, except routes that set their own address limit.
    generateKey: (ctx, tracker) => {
      const own = meta(CLIENT_KEYED, ctx) === true;
      return short(
        `address:${own ? `${ctx.getClass().name}.${ctx.getHandler().name}` : 'all'}:${tracker}`,
      );
    },
    // Hubs and payment providers are exempt from both (@SkipThrottle()).
    skipIf: (ctx) => meta(SKIP_DEFAULT, ctx) === true,
  },
];
