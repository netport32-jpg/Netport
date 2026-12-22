import { randomUUID } from 'node:crypto';
import type { Params } from 'nestjs-pino';
import { env, isProd } from './config/env';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Addresses without their secrets: any long part with a digit in it that is not a record id is
 * treated as a token (webhooks, invitations, router scripts), so a new secret URL is covered too.
 */
export const redactUrl = (url: string) => url.replace(/([?&](?:token|code|key|secret)=)[^&]+/gi, '$1[redacted]').replace(/[A-Za-z0-9_-]{20,}/g, (part) => (UUID.test(part) || !/\d/.test(part) ? part : '[token]'));

/** Structured JSON logs with secrets and PII redacted. */
export const loggerParams: Params = {
  pinoHttp: {
    level: env.LOG_LEVEL,
    genReqId: (req) => (req as unknown as { id?: string }).id ?? randomUUID(),
    customProps: () => ({ service: 'netport-api' }),
    autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/ready' },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.newPassword',
        '*.currentPassword',
        '*.passkey',
        '*.consumerKey',
        '*.consumerSecret',
        '*.token',
        '*.refreshToken',
        '*.accessToken',
        '*.code',
        '*.phone',
        '*.email',
        '*.MSISDN',
      ],
      censor: '[redacted]',
    },
    serializers: {
      req: (req: { id: string; method: string; url: string }) => ({
        id: req.id,
        method: req.method,
        url: redactUrl(req.url),
      }),
    },
    transport: isProd || env.NODE_ENV === 'test' ? undefined : { target: 'pino/file', options: { destination: 1 } },
  },
};
