import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fingerprintsOf } from './staging';

const LIVE = {
  DATABASE_URL: 'postgres://netport_app:x@dpg-live-a:5432/netport_db',
  API_PUBLIC_URL: 'https://api.live.test',
  PUBLIC_APP_URL: 'https://live.test',
  TENANT_BASE_DOMAIN: 'live.test',
  REDIS_URL: 'redis://red-live:6379',
  JWT_ACCESS_SECRET: 'live-jwt-secret-live-jwt-secret-0123456789',
  TOKEN_HASH_SECRET: 'live-hash-secret-live-hash-secret-0123456789',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
  ROUTER_HUBS: JSON.stringify([{ name: 'live', host: 'hub.live.test', port: 51820, publicKey: 'L'.repeat(43) + '=', tunnelIp: '10.64.0.1' }]),
};
/** The names and kinds of settings the live service has today (render.pilot.yaml): nothing about staging. */
const PRODUCTION = {
  ...LIVE,
  NODE_ENV: 'production',
  CORS_ORIGINS: 'https://live.test',
  COOKIE_SECURE: 'true',
  COOKIE_SAMESITE: 'none',
  MPESA_DRIVER: 'daraja',
  MPESA_ENV: 'production',
  MPESA_PLATFORM_CONSUMER_KEY: 'live-consumer-key',
  SMS_PROVIDER: 'africastalking',
  AT_USERNAME: 'live',
  AT_API_KEY: 'atsk_live_key_value',
  EMAIL_PROVIDER: 'smtp',
  SMTP_HOST: 'smtp.live.test',
};
const STAGING = {
  ...PRODUCTION,
  APP_ENV: 'staging',
  DATABASE_URL: 'postgres://netport_app:x@dpg-stage-a:5432/netport_staging',
  API_PUBLIC_URL: 'https://api.staging.test',
  PUBLIC_APP_URL: 'https://staging.test',
  TENANT_BASE_DOMAIN: 'staging.test',
  REDIS_URL: 'redis://red-stage:6379',
  JWT_ACCESS_SECRET: 'stage-jwt-secret-stage-jwt-secret-0123456789',
  TOKEN_HASH_SECRET: 'stage-hash-secret-stage-hash-secret-0123456789',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString('base64'),
  MPESA_ENV: 'sandbox',
  MPESA_PLATFORM_CONSUMER_KEY: 'sandbox-consumer-key',
  AT_API_KEY: 'sandbox-at-key',
  ROUTER_HUBS: '',
  STAGING_LIVE_FINGERPRINTS: Object.entries(fingerprintsOf(LIVE)).map(([k, v]) => `${k}:${v}`).join(','),
};

/** Loads src/config/env.ts in a new process, exactly as the server does at start. */
function start(settings: Record<string, string | undefined>) {
  const { PATH, SystemRoot } = process.env;
  const r = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', "const { env } = require('./src/config/env'); console.log('started', env.NODE_ENV)"], {
    cwd: path.resolve(__dirname, '../..'),
    env: { PATH, SystemRoot, DOTENV_CONFIG_PATH: '__none__', ...settings },
    encoding: 'utf8',
  });
  return { ok: r.status === 0, output: r.stdout + r.stderr };
}

describe('staging checks at start', () => {
  jest.setTimeout(60_000);

  it('production, which has none of these settings, starts as before', () => {
    expect(start(PRODUCTION)).toMatchObject({ ok: true, output: expect.stringContaining('started production') });
    expect(start({ ...PRODUCTION, APP_ENV: '', STAGING_LIVE_FINGERPRINTS: '', ALERT_SECOND_SMS_TO: '', ERROR_REPORT_URL: '' }).ok).toBe(true);
    expect(start({ ...PRODUCTION, APP_ENV: 'production' }).ok).toBe(true);
  });

  it('staging with its own settings starts, also with practice providers', () => {
    expect(start(STAGING)).toMatchObject({ ok: true });
    expect(start({ ...STAGING, SMS_PROVIDER: 'console', EMAIL_PROVIDER: 'console', MPESA_DRIVER: 'mock' }).ok).toBe(true);
    expect(start({ ...PRODUCTION, SMS_PROVIDER: 'console' }).ok).toBe(false);
  });

  it.each([
    ['production M-Pesa', { MPESA_ENV: 'production' }, 'MPESA_ENV'],
    ['a live payment key', { SOME_KEY: 'sk_live_0123456789abcdef' }, 'SOME_KEY'], // security-check: a made-up key for this test
    ['the live encryption key', { DATA_ENCRYPTION_KEY: LIVE.DATA_ENCRYPTION_KEY }, 'DATA_ENCRYPTION_KEY'],
    ['the live database', { DATABASE_URL: 'postgres://other:y@dpg-live-a.frankfurt-postgres.render.com/netport_db' }, 'DATABASE_URL'],
    ['the live database for migrations', { MIGRATION_DATABASE_URL: LIVE.DATABASE_URL }, 'MIGRATION_DATABASE_URL'],
    ['a live hub', { ROUTER_HUBS: LIVE.ROUTER_HUBS }, 'ROUTER_HUBS'],
    ['the live address', { API_PUBLIC_URL: `${LIVE.API_PUBLIC_URL}/` }, 'API_PUBLIC_URL'],
    ['no fingerprints to compare with', { STAGING_LIVE_FINGERPRINTS: '' }, 'STAGING_LIVE_FINGERPRINTS'],
  ])('staging does not start with %s', (_name, change, setting) => {
    const r = start({ ...STAGING, ...change });
    expect(r.ok).toBe(false);
    expect(r.output).toContain(setting);
    expect(r.output).not.toContain(LIVE.DATA_ENCRYPTION_KEY);
  });
});
