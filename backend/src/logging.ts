import { randomUUID } from 'node:crypto';
import type { Params } from 'nestjs-pino';
import { env, isProd } from './config/env';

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
        url: req.url.replace(/([?&](token|code)=)[^&]+/gi, '$1[redacted]').replace(/\/webhooks\/lnm\/(stk|c2b)\/[^/]+/, '/webhooks/lnm/$1/[token]'),
      }),
    },
    transport: isProd || env.NODE_ENV === 'test' ? undefined : { target: 'pino/file', options: { destination: 1 } },
  },
};
