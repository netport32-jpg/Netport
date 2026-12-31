import { createHash } from 'node:crypto';

/**
 * A staging copy must not be able to touch real customers. These checks run only with
 * APP_ENV=staging; without it (production today) nothing here is called at start.
 *
 * Live settings are compared by fingerprint, a one-way hash, so the live values are never kept in staging.
 */
export type Settings = Record<string, string | undefined>;

export const isStagingName = (appEnv: string | undefined) => appEnv?.trim().toLowerCase() === 'staging';

/** Settings that staging must have its own of. */
const OWN_SETTINGS = [
  'DATA_ENCRYPTION_KEY',
  'DATA_ENCRYPTION_KEY_PREVIOUS',
  'TOKEN_HASH_SECRET',
  'JWT_ACCESS_SECRET',
  'APP_DB_PASSWORD',
  'REDIS_URL',
  'API_PUBLIC_URL',
  'PUBLIC_APP_URL',
  'TENANT_BASE_DOMAIN',
  'HUB_API_TOKEN',
  'VPN_RELAY_URL',
  'VPN_RELAY_TOKEN',
  'AT_API_KEY',
  'SMS_INBOUND_TOKEN',
  'SMTP_PASS',
  'RESEND_API_KEY',
  'RESEND_WEBHOOK_SECRET',
  'MPESA_PLATFORM_CONSUMER_KEY',
  'MPESA_PLATFORM_CONSUMER_SECRET',
  'META_APP_SECRET',
  'VAPID_PRIVATE_KEY',
  'ANTHROPIC_API_KEY',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'VERCEL_TOKEN',
  'GENIEACS_PASSWORD',
] as const;
/** Without these four the list is not a real one, and staging does not start. */
const REQUIRED = ['DATABASE', 'DATA_ENCRYPTION_KEY', 'TOKEN_HASH_SECRET', 'JWT_ACCESS_SECRET'];

/** Key shapes that only live payment accounts have (Paystack, Stripe, Flutterwave). */
export const LIVE_KEY = /\b(?:sk|rk|pk)_live_\w|\bFLWSECK-\w/;

export const fingerprint = (value: string) => createHash('sha256').update(`netport:${value.trim().replace(/\/+$/, '')}`).digest('hex').slice(0, 32);

/** Server and database name only: the same database has an internal and an external address on Render. */
function databasePlace(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    const host = /^[\d.]+$/.test(u.hostname) ? u.hostname : u.hostname.split('.')[0];
    return `${host}${u.pathname}`;
  } catch {
    return null;
  }
}

function hubParts(json: string | undefined): string[] {
  try {
    const hubs = JSON.parse(json || '[]') as { host?: string; publicKey?: string; controlUrl?: string }[];
    return hubs.flatMap((h) => [h.host, h.publicKey, h.controlUrl]).filter((v): v is string => !!v);
  } catch {
    return [];
  }
}

/** Run on the live service; the result is pasted into STAGING_LIVE_FINGERPRINTS of the staging copy. */
export function fingerprintsOf(live: Settings): Record<string, string> {
  const out: Record<string, string> = {};
  const place = databasePlace(live.MIGRATION_DATABASE_URL || live.DATABASE_URL);
  if (place) out.DATABASE = fingerprint(place);
  for (const name of OWN_SETTINGS) if (live[name]?.trim()) out[name] = fingerprint(live[name]);
  hubParts(live.ROUTER_HUBS).forEach((v, i) => (out[`HUB_${i + 1}`] = fingerprint(v)));
  return out;
}

export function parseFingerprints(list: string | undefined): Map<string, string> {
  return new Map((list ?? '').split(',').map((p) => p.trim().split(':')).filter((p) => p.length === 2 && /^[0-9a-f]{32}$/.test(p[1])) as [string, string][]);
}

/** Every reason this staging copy may not start. Names of settings only, never their values. */
export function stagingProblems(settings: Settings): string[] {
  const problems: string[] = [];
  const live = parseFingerprints(settings.STAGING_LIVE_FINGERPRINTS);
  const missing = REQUIRED.filter((name) => !live.has(name));
  if (missing.length) problems.push(`STAGING_LIVE_FINGERPRINTS: has no ${missing.join(', ')}. Make the list with "staging.js fingerprint" on the live service`);
  const hashes = new Set(live.values());
  const isLive = (value: string | null | undefined) => !!value?.trim() && hashes.has(fingerprint(value));

  for (const name of OWN_SETTINGS) if (isLive(settings[name])) problems.push(`${name}: is the live one; staging needs its own`);
  for (const name of ['DATABASE_URL', 'MIGRATION_DATABASE_URL']) if (isLive(databasePlace(settings[name]))) problems.push(`${name}: is the live database`);
  if (hubParts(settings.ROUTER_HUBS).some(isLive)) problems.push('ROUTER_HUBS: names a live hub');
  if (settings.MPESA_ENV?.trim() === 'production') problems.push('MPESA_ENV: must be sandbox on staging');
  for (const [name, value] of Object.entries(settings)) if (value && LIVE_KEY.test(value)) problems.push(`${name}: holds a live payment key`);
  return problems;
}
