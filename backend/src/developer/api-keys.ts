import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';
import { randomAlnum } from '../common/crypto';

/** What an API key may do. Keys get only the scopes ticked when they are created. */
export const API_SCOPES = {
  'customers:read': 'Read customers, their package and balance',
  'customers:write': 'Add customers and update their details',
  'plans:read': 'Read packages and prices',
  'payments:read': 'Read payments',
  'payments:write': 'Record payments for staff to approve',
  'payments:credit': 'Record payments that are credited at once (no approval)',
  'invoices:read': 'Read customer invoices',
  'tickets:read': 'Read support tickets',
  'tickets:write': 'Open support tickets for customers',
} as const;
export type ApiScope = keyof typeof API_SCOPES;
export const API_SCOPE_IDS = Object.keys(API_SCOPES) as [ApiScope, ...ApiScope[]];

/** Events a webhook endpoint can subscribe to. */
export const WEBHOOK_EVENTS = {
  'payment.received': 'A customer payment was credited',
  'customer.created': 'A customer was added',
  'customer.updated': 'Customer details changed',
  'customer.suspended': 'Staff suspended a customer',
  'customer.activated': 'Staff reactivated a customer',
  'ticket.created': 'A support ticket was opened',
  'ticket.resolved': 'A support ticket was resolved',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
export const WEBHOOK_EVENT_IDS = Object.keys(WEBHOOK_EVENTS) as [WebhookEvent, ...WebhookEvent[]];

const KEY_PREFIX = 'np_live_';
const ID_LEN = 10;
const SECRET_LEN = 32;
const KEY_RE = new RegExp(`^${KEY_PREFIX}([A-Za-z0-9]{${ID_LEN}})([A-Za-z0-9]{${SECRET_LEN}})$`);

/** Keyed hash at rest (HMAC with the server secret), so a database leak alone can't check guesses. */
export const hashApiKey = (key: string) => createHmac('sha256', env.TOKEN_HASH_SECRET).update(`api-key:${key}`).digest('hex');

/** A new key: shown once to the person creating it; only prefix and hash are stored. */
export function newApiKey(): { key: string; prefix: string; hash: string } {
  const key = `${KEY_PREFIX}${randomAlnum(ID_LEN)}${randomAlnum(SECRET_LEN)}`;
  return { key, prefix: key.slice(0, KEY_PREFIX.length + ID_LEN), hash: hashApiKey(key) };
}

/** The lookup prefix of a well-formed key, or null. */
export function prefixOf(key: string): string | null {
  return KEY_RE.test(key) ? key.slice(0, KEY_PREFIX.length + ID_LEN) : null;
}

export function keyMatches(key: string, storedHash: string): boolean {
  const a = Buffer.from(hashApiKey(key), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Signature header for a webhook: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.
 * Receivers recompute it with their signing secret and reject old timestamps (replays).
 */
export function signWebhook(secret: string, body: string, at = Math.floor(Date.now() / 1000)): string {
  const sig = createHmac('sha256', secret).update(`${at}.${body}`).digest('hex');
  return `t=${at},v1=${sig}`;
}

/** Minutes before attempt n+1 (1-based): about 3 days of retries in total. */
export const RETRY_MINUTES = [1, 5, 30, 120, 360, 720, 1440, 1440];
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
/** An endpoint that keeps failing is switched off, so dead URLs don't pile up work. */
export const DISABLE_AFTER_FAILURES = 50;

export const newWebhookSecret = () => `whsec_${randomAlnum(40)}`;
