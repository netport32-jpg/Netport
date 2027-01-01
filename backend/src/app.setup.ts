import type { IncomingMessage } from 'node:http';
import { json, type NextFunction, type Request, type Response } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { countResponses } from './alerts/server-errors';
import { env, isProd, isStaging } from './config/env';
import { refuseLiveAccounts } from './config/staging-guard';
import { isCorsAllowedCustomDomain } from './common/cors-custom-domains';
import { requestContextMiddleware } from './common/request-context.middleware';
import { badRequest } from './common/errors';
import { verifyAccessToken } from './auth/tokens';

/** Exact allowlist, plus tenant subdomains and verified custom domains. */
export function corsOriginCheck(origin: string | undefined): boolean {
  if (!origin) return true; // same-origin, curl, server-to-server
  if (env.CORS_ORIGINS.includes(origin)) return true;
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    const secure = url.protocol === 'https:' || (!isProd && url.protocol === 'http:');
    if (!secure) return false;

    if (env.CORS_ALLOW_TENANT_SUBDOMAINS && env.TENANT_BASE_DOMAIN) {
      const base = env.TENANT_BASE_DOMAIN.toLowerCase();
      if (host.endsWith(`.${base}`)) {
        const label = host.slice(0, -(base.length + 1));
        if (/^[a-z0-9-]{1,63}$/.test(label)) return true;
      }
    }

    if (env.CORS_ALLOW_CUSTOM_DOMAINS && isCorsAllowedCustomDomain(host)) return true;
  } catch {
    return false;
  }
  return false;
}

const bearerIsValid = (req: Request): boolean => {
  try {
    verifyAccessToken((req.headers.authorization ?? '').replace(/^Bearer /, ''));
    return true;
  } catch {
    return false;
  }
};

// Webhook signatures are over the exact bytes received: keep them, only where needed.
const verify = (req: IncomingMessage & { rawBody?: Buffer }, _res: unknown, buf: Buffer) => {
  if (/^\/webhooks\/(paystack\/|paystack-platform|whatsapp|resend)/.test(req.url ?? '')) req.rawBody = buf;
};
// Nobody who calls us compresses request bodies, so none is ever unpacked: no zip bombs, no decoder bugs (415).
const parsers = { small: json({ limit: '64kb', verify, inflate: false }), normal: json({ limit: '256kb', verify, inflate: false }), document: json({ limit: '1mb', verify, inflate: false }), csv: json({ limit: '6mb', verify, inflate: false }), statement: json({ limit: '11mb', verify, inflate: false }), batch: json({ limit: '3mb', verify, inflate: false }) };

/**
 * Reading a body happens before any sign-in check, so a stranger only gets a small one. Files as
 * JSON text (customer lists, bank statements) need a valid access token before we read megabytes.
 */
function jsonParser(req: Request, res: Response, next: NextFunction): void {
  const path = req.path;
  const pick = /^\/webhooks\/whatsapp/.test(path)
    ? parsers.batch // Meta batches up to 3 MB; signed, and throttled by them
    : /^\/(webhooks|auth|portal|radius(?!\/accounting\/batch)|onboarding)\//.test(path)
      ? parsers.small
      : /^\/payments\/statements\//.test(path) && bearerIsValid(req)
        ? parsers.statement // 5 MB of text; quotes and line ends take two characters inside JSON
        : /^\/imports\//.test(path) && bearerIsValid(req)
          ? parsers.csv
          : /^\/assistant\/knowledge\//.test(path) && bearerIsValid(req)
            ? parsers.document
            : parsers.normal;
  pick(req, res, next);
}

/** HTTP pipeline shared by main.ts and the e2e tests. Requires `bodyParser: false` at create time. */
export function configureApp(app: NestExpressApplication): void {
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(countResponses);
  app.use(requestContextMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      hsts: isProd ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );
  app.use(cookieParser());
  // A NUL byte is never part of a real address; Postgres refuses to store one.
  app.use((req: Request, _res: Response, next: NextFunction) => next(/%00/i.test(req.url) ? badRequest('INVALID_TEXT', 'The address contains a character we cannot accept') : undefined));
  app.use(jsonParser);
  app.useBodyParser('urlencoded', { extended: false, limit: '100kb', inflate: false });
  // Router discovery uploads are raw byte chunks (a UTF-8 character may span two chunks).
  app.useBodyParser('raw', { type: (req: IncomingMessage) => !!req.url?.startsWith('/r/discovery/part/'), limit: '20kb', inflate: false });
  if (isStaging) {
    app.use(refuseLiveAccounts);
    app.use((_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      next();
    });
  }
  app.enableCors({
    origin: (origin, cb) => cb(null, corsOriginCheck(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Tenant-Slug',
      'X-Tenant-Host',
      'X-Request-Id',
      'Idempotency-Key',
    ],
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'Content-Disposition'],
    maxAge: 600,
  });
}
