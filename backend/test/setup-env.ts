/**
 * Runs before every test file (jest `setupFiles`), i.e. before src/config/env.ts is imported.
 * Tests never read backend/.env; everything they need is pinned here.
 */
import { pgUrlsFor, resolveTestDbName } from './test-db';

const urls = pgUrlsFor(resolveTestDbName());

Object.assign(process.env, {
  DOTENV_CONFIG_PATH: '__no_dotenv_in_tests__',
  NODE_ENV: 'test',
  LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'fatal',
  DATABASE_URL: urls.app,
  MIGRATION_DATABASE_URL: urls.migration,
  DATABASE_POOL_MAX: '5',
  REDIS_URL: '',
  RUN_WORKERS_IN_WEB: 'false',
  PUBLIC_APP_URL: 'http://localhost:8080',
  API_PUBLIC_URL: 'http://localhost:3000',
  TENANT_BASE_DOMAIN: 'localhost',
  CORS_ORIGINS: 'http://localhost:8080',
  JWT_ACCESS_SECRET: 'test-access-secret-test-access-secret-0123456789',
  TOKEN_HASH_SECRET: 'test-token-hash-secret-test-token-hash-0123456789',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  COOKIE_SECURE: 'false',
  // Tests never call the internet; test/sign-in-hardening answers for the service itself.
  PASSWORD_LEAK_CHECK: 'false',
  SMS_PROVIDER: 'console',
  EMAIL_PROVIDER: 'console',
  MPESA_DRIVER: 'mock',
  MPESA_ENV: 'sandbox',
  MPESA_CALLBACK_IP_ALLOWLIST: '',
  SIGNUP_ENABLED: 'true',
  OTP_RESEND_COOLDOWN_SECONDS: '0',
  OTP_MAX_SENDS_PER_HOUR: '1000',
  ROUTER_TUNNEL_CIDR: '10.64.0.0/16',
  PAYSTACK_DRIVER: 'mock',
  HUB_API_TOKEN: 'test-hub-token-test-hub-token-0123456789',
  // SMS connector tests talk to a fake provider on 127.0.0.1 over http (refused in production).
  OUTBOUND_ALLOW_PRIVATE: 'true',
  ASSISTANT_DRIVER: 'mock',
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'test-meta-app-secret-0123456789',
  META_ES_CONFIG_ID: '9876543210',
  META_WEBHOOK_VERIFY_TOKEN: 'test-meta-verify-token-0123456789',
  SMS_INBOUND_TOKEN: 'test-sms-inbound-token-test-sms-inbound-0123',
  ROUTER_HUBS: JSON.stringify([{ name: 'test-hub', host: 'hub.test.invalid', port: 51820, publicKey: 'A'.repeat(43) + '=', tunnelIp: '10.64.0.1' }]),
});
