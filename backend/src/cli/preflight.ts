/**
 * Go-live check: `npm run preflight` (dev) or `npm run preflight:prod` (built image).
 * Reads the same environment the API reads, then checks the database and Redis.
 * Prints names of settings only, never their values. Exit code 1 if anything blocks launch.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { envSchema, type Env } from '../config/env';

type Level = 'block' | 'warn' | 'ok';
const results: { level: Level; name: string; note: string }[] = [];
const add = (level: Level, name: string, note: string) => results.push({ level, name, note });

function settingChecks(e: Env) {
  const prod = e.NODE_ENV === 'production';
  const need = (ok: boolean, name: string, note: string, level: Level = prod ? 'block' : 'warn') =>
    add(ok ? 'ok' : level, name, ok ? 'set' : note);

  need(prod, 'NODE_ENV', 'not production: test and console providers are allowed', 'warn');
  need(!e.PUBLIC_APP_URL.includes('localhost'), 'PUBLIC_APP_URL', 'points at localhost');
  need(!e.API_PUBLIC_URL.includes('localhost'), 'API_PUBLIC_URL', 'points at localhost; M-Pesa and routers cannot reach it');
  need(e.TENANT_BASE_DOMAIN !== 'localhost', 'TENANT_BASE_DOMAIN', 'still localhost: ISP addresses will not work');
  if (prod) need(e.PUBLIC_APP_URL.startsWith('https://') && e.API_PUBLIC_URL.startsWith('https://'), 'https addresses', 'PUBLIC_APP_URL and API_PUBLIC_URL must be https');
  need(!!e.MIGRATION_DATABASE_URL, 'MIGRATION_DATABASE_URL', 'unset: migrations would run as the runtime role', 'warn');

  need(!!e.ROUTER_HUBS.length, 'ROUTER_HUBS', 'empty: ISPs cannot connect routers until a hub VPS is listed');
  if (e.ROUTER_HUBS.length) need(e.ROUTER_HUBS.length >= 2, 'ROUTER_HUBS (second hub)', 'only one hub: no failover if it goes down', 'warn');
  need(!!e.HUB_API_TOKEN, 'HUB_API_TOKEN', 'unset: PPPoE and hotspot logins through FreeRADIUS are refused');
  need(!!e.VPN_RELAY_URL || e.ROUTER_HUBS.some((h) => h.controlUrl), 'VPN_RELAY_URL or hub controlUrl', 'routers cannot be managed (speed changes, disconnects)');
  need(!!e.VPN_RELAY_TOKEN && e.VPN_RELAY_TOKEN.length >= 32, 'VPN_RELAY_TOKEN', 'unset or shorter than 32 characters: the hubs refuse the API');

  need(!!e.MPESA_PLATFORM_CONSUMER_KEY && !!e.MPESA_PLATFORM_CONSUMER_SECRET, 'MPESA_PLATFORM_CONSUMER_KEY/SECRET', 'unset: ISPs cannot pay NetPort invoices by M-Pesa', 'warn');
  need(e.MPESA_ENV === 'production' || !prod, 'MPESA_ENV', 'sandbox in production: real payments will not arrive');
  need(e.MPESA_CALLBACK_IP_ALLOWLIST.length > 0, 'MPESA_CALLBACK_IP_ALLOWLIST', "empty: callbacks accepted from any address (Safaricom's IPs recommended)", 'warn');

  need(e.EMAIL_PROVIDER !== 'console', 'EMAIL_PROVIDER', 'console: sign-up and invite emails are only logged');
  need(e.SMS_PROVIDER !== 'console', 'SMS_PROVIDER', 'console: SMS are only logged');
  need(!!e.S3_BUCKET && !!e.S3_ACCESS_KEY_ID && !!e.S3_SECRET_ACCESS_KEY, 'S3_BUCKET + keys', 'unset: logos and uploads are lost on every redeploy, and backups stay on the server');
  need(e.ALERT_EMAIL_TO.length > 0, 'ALERT_EMAIL_TO', 'nobody is told about security bursts or failing payments', 'warn');
  need(e.CAPTCHA_PROVIDER !== 'none', 'CAPTCHA_PROVIDER', 'no captcha on sign-up and login (rate limits still apply)', 'warn');
  need(!!process.env.ANTHROPIC_API_KEY, 'ANTHROPIC_API_KEY', 'unset: the support assistant is off', 'warn');
  need(!e.META_APP_ID || !!e.META_APP_SECRET, 'META_* (WhatsApp)', 'incomplete', 'warn');
  need(!!e.SMS_INBOUND_TOKEN, 'SMS_INBOUND_TOKEN', 'unset: replies to the platform SMS number are not received', 'warn');
}

async function databaseChecks(e: Env) {
  const ssl = e.DATABASE_SSL ? { rejectUnauthorized: false } : undefined; // security-check: the database is on a private network and signs its own certificate
  const pool = new Pool({ connectionString: e.DATABASE_URL, ssl, max: 1, connectionTimeoutMillis: 8000 });
  try {
    const { rows } = await pool.query<{ u: string; s: boolean; b: boolean }>(
      'select current_user as u, rolsuper as s, rolbypassrls as b from pg_roles where rolname = current_user',
    );
    const r = rows[0];
    add(r && !r.s && !r.b ? 'ok' : 'block', 'DATABASE_URL role', r && !r.s && !r.b ? 'cannot bypass row-level security' : 'bypasses row-level security: use netport_app');
    // Migration and owner tables are read with the owner role, which the runtime role may not see.
    const admin = e.MIGRATION_DATABASE_URL ? new Pool({ connectionString: e.MIGRATION_DATABASE_URL, ssl, max: 1, connectionTimeoutMillis: 8000 }) : pool;
    const journal = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../drizzle/meta/_journal.json'), 'utf8')) as { entries: unknown[] };
    const applied = await admin
      .query<{ n: string }>('select count(*)::text as n from drizzle.__drizzle_migrations')
      .then((x) => Number(x.rows[0]?.n ?? 0))
      .catch(() => -1);
    const want = journal.entries.length;
    if (applied === -1) add('warn', 'Migrations', 'could not read the migrations table with this role (run npm run db:migrate)');
    else add(applied >= want ? 'ok' : 'block', 'Migrations', applied >= want ? `${applied} applied` : `${applied} of ${want} applied: run npm run db:migrate`);
    const owners = await admin.query<{ n: string }>("select count(*)::text as n from platform_users where status = 'active'").catch(() => null);
    if (owners) add(Number(owners.rows[0]?.n) > 0 ? 'ok' : 'block', 'Platform owner', Number(owners.rows[0]?.n) > 0 ? 'exists' : 'none: run npm run bootstrap:owner');
    if (admin !== pool) await admin.end();
  } catch (err) {
    add('block', 'Database', `cannot connect: ${(err as Error).message}`);
  } finally {
    await pool.end();
  }
}

async function redisChecks(e: Env) {
  if (!e.REDIS_URL) return;
  const r = new Redis(e.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 8000 });
  try {
    await r.connect();
    const policy = (await r.config('GET', 'maxmemory-policy').catch(() => [])) as string[];
    add('ok', 'Redis', 'reachable');
    if (policy[1] && policy[1] !== 'noeviction') add('block', 'Redis maxmemory-policy', `${policy[1]}: must be noeviction or queued jobs can vanish`);
  } catch (err) {
    add('block', 'Redis', `cannot connect: ${(err as Error).message}`);
  } finally {
    r.disconnect();
  }
}

async function main() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    for (const i of parsed.error.issues) add('block', i.path.join('.') || 'environment', i.message);
  } else {
    settingChecks(parsed.data);
    await databaseChecks(parsed.data);
    await redisChecks(parsed.data);
  }
  const mark = { block: 'MUST FIX', warn: 'check   ', ok: 'ok      ' };
  for (const lvl of ['block', 'warn', 'ok'] as const) {
    for (const r of results.filter((x) => x.level === lvl)) console.log(`${mark[lvl]}  ${r.name}: ${r.note}`);
  }
  const blocks = results.filter((r) => r.level === 'block').length;
  console.log(blocks ? `\n${blocks} thing(s) must be fixed before launch.` : '\nNothing blocks launch.');
  process.exit(blocks ? 1 : 0);
}

void main();
