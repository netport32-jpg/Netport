import net from 'node:net';
import axios, { type AxiosRequestConfig } from 'axios';
import type { NextFunction, Request, Response } from 'express';
import { badRequest } from '../common/errors';
import { SmsGatewayClient } from '../messaging/gateways/gateway.client';
import { AfricasTalkingSms, ResendEmail, SmtpEmail } from '../messaging/senders';
import { GraphClient } from '../whatsapp/graph.client';
import { dialog360, twilioWa } from '../whatsapp/providers';
import { env } from './env';
import { LIVE_KEY } from './staging';

/**
 * The blocks of a running staging copy (APP_ENV=staging). They sit at the last step before a message,
 * a payment request or a connection leaves, so no feature has to remember them, and a new one is
 * refused until its server is listed.
 */
export class StagingRefusal extends Error {
  constructor(what: string) {
    super(`Staging refused ${what}`);
    this.name = 'StagingRefusal';
  }
}

/** Payment test servers. Paystack, Flutterwave and Stripe use one server for both: there the key decides. */
const TEST_SERVERS = [
  'localhost',
  '127.0.0.1',
  '::1',
  'sandbox.safaricom.co.ke',
  'api.sandbox.africastalking.com',
  'api.paystack.co',
  'api.flutterwave.com',
  'api.stripe.com',
  'cybqa.pesapal.com',
  'api-m.sandbox.paypal.com',
  'challenges.cloudflare.com',
];

function hostOf(url: string | undefined): string[] {
  try {
    return url ? [new URL(url).hostname.replace(/^\[|\]$/g, '')] : [];
  } catch {
    return [];
  }
}

function allowedHosts(): string[] {
  const own = [env.DATABASE_URL, env.MIGRATION_DATABASE_URL, env.REDIS_URL, env.VPN_RELAY_URL, env.GENIEACS_URL, env.S3_ENDPOINT, env.ROUTEROS_RELEASES_URL, env.ERROR_REPORT_URL, ...env.ROUTER_HUBS.map((h) => h.controlUrl)];
  return [...TEST_SERVERS, ...own.flatMap(hostOf), ...(env.SMTP_HOST ? [env.SMTP_HOST] : []), ...(env.EMAIL_PROVIDER === 'resend' ? ['api.resend.com'] : []), ...env.STAGING_ALLOWED_HOSTS].map((h) => h.toLowerCase());
}

/** 0712…, 712…, 254712… and +254 712… are one number. */
const plain = (address: string) => (address.includes('@') ? address.trim().toLowerCase() : address.replace(/\D/g, '').replace(/^0+/, '').replace(/^254(?=\d{9}$)/, ''));

function guardRecipient(target: object, method: string, recipient: (args: unknown[]) => unknown): void {
  const holder = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const send = holder[method];
  if (typeof send !== 'function') throw new Error(`Staging cannot guard ${method}: it no longer exists`);
  holder[method] = async function (this: unknown, ...args: unknown[]) {
    const to = recipient(args);
    const listed = new Set(env.STAGING_ALLOWED_RECIPIENTS.map(plain));
    if (typeof to !== 'string' || !listed.has(plain(to))) throw new StagingRefusal('a message to somebody who is not in STAGING_ALLOWED_RECIPIENTS');
    return send.apply(this, args);
  };
}

/** Every connection of this process starts here: axios, fetch, mail, database and Redis alike. */
function guardConnections(): void {
  const allowed = allowedHosts();
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    // Node passes ([options, callback]), (options), (port, host) or (path).
    const first = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string; path?: string } | number | string;
    const isLocalPath = typeof first === 'string' ? Number.isNaN(Number(first)) : typeof first === 'object' && !!first?.path && !first.host;
    const host = String((typeof first === 'object' ? first?.host : typeof args[1] === 'string' ? args[1] : undefined) ?? 'localhost').toLowerCase();
    if (isLocalPath || allowed.some((h) => host === h || host.endsWith(`.${h}`))) return connect.apply(this, args);
    // Reported like any failed connection, so callers handle it the way they handle a server that is away.
    const refusal = new StagingRefusal(`a connection to ${host}. Add it to STAGING_ALLOWED_HOSTS if staging may use it`);
    process.nextTick(() => this.destroy(refusal));
    return this;
  };
}

function guardPaymentKeys(): void {
  const send = axios.getAdapter(axios.defaults.adapter);
  axios.defaults.adapter = async (config) => {
    const { headers, data, auth, url, params } = config as AxiosRequestConfig;
    if (LIVE_KEY.test(JSON.stringify([headers, data, auth, url, params]))) throw new StagingRefusal('a live payment key');
    return send(config);
  };
}

/** Call once, before the app is created: HTTP clients copy their settings when they are made. */
export function installStagingGuard(): void {
  guardConnections();
  guardPaymentKeys();
  const toField = ([msg]: unknown[]) => (msg as { to?: unknown }).to;
  guardRecipient(AfricasTalkingSms.prototype, 'send', toField);
  guardRecipient(SmtpEmail.prototype, 'send', toField);
  guardRecipient(ResendEmail.prototype, 'send', toField);
  guardRecipient(SmsGatewayClient.prototype, 'send', ([, vars]) => (vars as { to?: unknown }).to);
  for (const m of ['sendText', 'sendTemplate', 'sendInteractive']) guardRecipient(GraphClient.prototype, m, (args) => args[2]);
  for (const m of ['sendText', 'sendTemplate', 'sendInteractive']) guardRecipient(dialog360, m, (args) => args[1]);
  for (const m of ['sendText', 'sendContent']) guardRecipient(twilioWa, m, (args) => args[3]);
}

function isLiveAccount(body: unknown, path: string, method: string): boolean {
  if (!body || typeof body !== 'object') return false;
  const b = body as { environment?: unknown; config?: { mode?: unknown } };
  if (b.environment === 'production' || b.config?.mode === 'live') return true;
  // A new collection account is a production one unless it says otherwise.
  if (method === 'POST' && /\/collection-accounts\/?$/.test(path) && b.environment !== 'sandbox') return true;
  return LIVE_KEY.test(JSON.stringify(body));
}

/** Live payment accounts are refused when saved too, so the mistake is seen at once. */
export function refuseLiveAccounts(req: Request, _res: Response, next: NextFunction): void {
  next(isLiveAccount(req.body, req.path, req.method) ? badRequest('STAGING_TEST_ACCOUNTS_ONLY', 'This is a test copy. Use sandbox or test payment details only.') : undefined);
}
