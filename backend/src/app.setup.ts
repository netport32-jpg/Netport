import type { IncomingMessage } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { env, isProd } from './config/env';
import { isCorsAllowedCustomDomain } from './common/cors-custom-domains';
import { requestContextMiddleware } from './common/request-context.middleware';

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

/** HTTP pipeline shared by main.ts and the e2e tests. Requires `bodyParser: false` at create time. */
export function configureApp(app: NestExpressApplication): void {
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(requestContextMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      hsts: isProd ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );
  app.use(cookieParser());
  // Statement imports carry CSV text in JSON; everything else is small.
  app.useBodyParser('json', {
    limit: '6mb',
    // Webhook signatures are over the exact bytes received: keep them, only where needed.
    verify: (req: IncomingMessage & { rawBody?: Buffer }, _res: unknown, buf: Buffer) => {
      if (req.url?.startsWith('/webhooks/paystack/') || req.url?.startsWith('/webhooks/paystack-platform') || req.url?.startsWith('/webhooks/whatsapp')) req.rawBody = buf;
    },
  });
  app.useBodyParser('urlencoded', { extended: false, limit: '100kb' });
  // Router discovery uploads are raw byte chunks (a UTF-8 character may span two chunks).
  app.useBodyParser('raw', { type: (req: IncomingMessage) => !!req.url?.startsWith('/r/discovery/part/'), limit: '20kb' });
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
