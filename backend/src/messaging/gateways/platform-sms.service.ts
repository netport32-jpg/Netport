import { Injectable, Logger } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { badRequest, notFound } from '../../common/errors';
import { decryptSecret, encryptSecret } from '../../common/crypto';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { platformSmsGateways } from '../../database/schema';
import { SmsSender } from '../senders';
import { maybeReached, SmsGatewayClient } from './gateway.client';
import { firstValue, type SmsLookups } from './gateway-spec';
import { presetByKey, SMS_PRESETS } from './presets';

/** Secrets are encrypted with this fixed context instead of a tenant id. */
const PLATFORM_CONTEXT = 'platform';
const CACHE_MS = 30_000;
const FAILURES_BEFORE_COOLDOWN = 3;
const COOLDOWN_MS = 5 * 60_000;

export interface PlatformGatewayInput {
  provider: string;
  name?: string;
  priority?: number;
  enabled?: boolean;
  costKesPerSegment?: number;
  senderId?: string | null;
  config?: Record<string, string>;
  /** Only the values being set; blank or missing keeps what is stored. */
  secrets?: Record<string, string>;
}

export interface PlatformSendAttempt {
  ok: boolean;
  provider: string;
  gatewayId: string | null;
  providerMessageId: string | null;
  costKes: number | null;
  error: string | null;
  /** No answer: the provider may have sent it all the same. */
  ambiguous: boolean;
}

type Row = typeof platformSmsGateways.$inferSelect;

/**
 * NetPort's own SMS providers for the messages ISPs buy from us. Cheapest healthy provider first
 * (by priority), failover to the next on a refusal, the environment provider as the last resort.
 * A provider that fails three times in a row rests for five minutes so messages don't wait on it.
 */
@Injectable()
export class PlatformSmsService {
  private readonly logger = new Logger(PlatformSmsService.name);
  private cache: { rows: Row[]; at: number } | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly client: SmsGatewayClient,
    private readonly fallback: SmsSender,
  ) {}

  catalog() {
    return SMS_PRESETS.map((p) => ({ key: p.key, name: p.name, docsUrl: p.docsUrl, fields: p.fields, senderRequired: p.senderRequired }));
  }

  private dto(r: Row) {
    return {
      id: r.id,
      provider: r.provider,
      providerName: presetByKey(r.provider)?.name ?? r.provider,
      name: r.name,
      priority: r.priority,
      enabled: r.enabled,
      costKesPerSegment: r.costKesPerSegment,
      senderId: r.senderId,
      config: r.config,
      secretsHint: r.secretsHint,
      resting: !!r.cooldownUntil && r.cooldownUntil.getTime() > Date.now(),
      consecutiveFailures: r.consecutiveFailures,
      lastOkAt: r.lastOkAt?.toISOString() ?? null,
      lastError: r.lastError,
      lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
    };
  }

  async list() {
    const rows = await this.db.asSystem((tx) => tx.select().from(platformSmsGateways).orderBy(asc(platformSmsGateways.priority), asc(platformSmsGateways.createdAt)));
    return { catalog: this.catalog(), gateways: rows.map((r) => this.dto(r)), fallback: this.fallback.name };
  }

  private validate(provider: string, config: Record<string, string>, secrets: Record<string, string>, senderId: string | null) {
    const preset = presetByKey(provider);
    if (!preset || provider === 'custom') throw badRequest('UNKNOWN_SMS_PROVIDER', 'Pick a provider from the list');
    for (const f of preset.fields) {
      const v = f.secret ? secrets[f.key] : config[f.key];
      if (f.required && !v?.trim()) throw badRequest('SMS_FIELD_REQUIRED', `${f.label} is required`);
      if (!f.secret && v && f.pattern && !new RegExp(f.pattern).test(v)) throw badRequest('SMS_FIELD_INVALID', f.patternHint ?? `${f.label} is not valid`);
    }
    if (preset.senderRequired && !senderId?.trim()) throw badRequest('SMS_SENDER_REQUIRED', `${preset.name} needs a sender ID`);
    return preset;
  }

  private secretsOf(r: Row): Record<string, string> {
    if (!r.secretsEnc) return {};
    try {
      return JSON.parse(decryptSecret(r.secretsEnc, PLATFORM_CONTEXT)) as Record<string, string>;
    } catch {
      return {};
    }
  }

  async save(id: string | null, input: PlatformGatewayInput) {
    const cur = id ? await this.load(id) : null;
    const provider = input.provider ?? cur?.provider;
    const config = Object.fromEntries(Object.entries({ ...(cur?.config ?? {}), ...(input.config ?? {}) }).filter(([, v]) => typeof v === 'string' && v.trim()));
    const secrets = { ...(cur && cur.provider === provider ? this.secretsOf(cur) : {}) };
    for (const [k, v] of Object.entries(input.secrets ?? {})) if (v?.trim()) secrets[k] = v.trim();
    const senderId = input.senderId !== undefined ? input.senderId?.trim() || null : (cur?.senderId ?? null);
    const preset = this.validate(provider, config, secrets, senderId);
    const firstSecret = preset.fields.find((f) => f.secret);
    const values = {
      provider,
      name: input.name?.trim() || cur?.name || preset.name,
      priority: input.priority ?? cur?.priority ?? 100,
      enabled: input.enabled ?? cur?.enabled ?? true,
      costKesPerSegment: input.costKesPerSegment ?? cur?.costKesPerSegment ?? 0,
      senderId,
      config,
      secretsEnc: Object.keys(secrets).length ? encryptSecret(JSON.stringify(secrets), PLATFORM_CONTEXT) : null,
      secretsHint: firstSecret && secrets[firstSecret.key] ? secrets[firstSecret.key].slice(-4) : null,
      consecutiveFailures: 0,
      cooldownUntil: null,
      updatedAt: new Date(),
    };
    const [row] = await this.db.asSystem((tx) =>
      id ? tx.update(platformSmsGateways).set(values).where(eq(platformSmsGateways.id, id)).returning() : tx.insert(platformSmsGateways).values(values).returning(),
    );
    this.cache = null;
    return this.dto(row);
  }

  /** When to say that this provider runs out. Null: never. */
  async setStockLevel(id: string, lowSms: number | null) {
    await this.load(id);
    await this.db.asSystem((tx) => tx.update(platformSmsGateways).set({ stockLowSms: lowSms }).where(eq(platformSmsGateways.id, id)));
  }

  async remove(id: string) {
    await this.load(id);
    await this.db.asSystem((tx) => tx.delete(platformSmsGateways).where(eq(platformSmsGateways.id, id)));
    this.cache = null;
    return { removed: true };
  }

  private async load(id: string): Promise<Row> {
    const [r] = await this.db.asSystem((tx) => tx.select().from(platformSmsGateways).where(eq(platformSmsGateways.id, id)));
    if (!r) throw notFound('SMS provider', 'SMS_PROVIDER_NOT_FOUND');
    return r;
  }

  /** Sends one real SMS through this provider only, so a wrong key shows up before customers depend on it. */
  async test(id: string, to: string) {
    const r = await this.load(id);
    const a = await this.attempt(r, { to, message: 'NetPort test: this SMS provider works.', sender: r.senderId, ref: `test-${Date.now()}` });
    return { ok: a.ok, error: a.error, providerMessageId: a.providerMessageId, gateway: this.dto(await this.load(id)) };
  }

  /** Asks one provider about a message or the account. Null: that provider is gone or cannot be asked. */
  async ask(id: string, what: 'status' | 'balance', ref = ''): Promise<{ lookup: NonNullable<SmsLookups['status'] | SmsLookups['balance']>; answer: unknown } | null> {
    const [r] = await this.db.asSystem((tx) => tx.select().from(platformSmsGateways).where(eq(platformSmsGateways.id, id)));
    const lookup = r && presetByKey(r.provider)?.lookups?.[what];
    if (!lookup) return null;
    return { lookup, answer: await this.client.ask(lookup.request, { to: '', message: '', sender: null, ref, config: r.config, secrets: this.secretsOf(r) }) };
  }

  /** What is left at each provider, as last asked. */
  async stock() {
    const rows = await this.db.asSystem((tx) => tx.select().from(platformSmsGateways).orderBy(asc(platformSmsGateways.priority), asc(platformSmsGateways.createdAt)));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      enabled: r.enabled,
      canAsk: !!presetByKey(r.provider)?.lookups?.balance,
      stockSms: r.stockSms,
      checkedAt: r.stockCheckedAt?.toISOString() ?? null,
      error: r.stockError,
      failingSince: r.stockFailingSince?.toISOString() ?? null,
      /** Tell NetPort when fewer are left. */
      lowSms: r.stockLowSms,
    }));
  }

  async refreshStock(): Promise<void> {
    const failing = sql`coalesce(stock_failing_since, now())`;
    for (const p of (await this.stock()).filter((x) => x.enabled && x.canAsk)) {
      const patch = await this.ask(p.id, 'balance').then(
        (r) => {
          const n = Number(firstValue(r?.answer, r ? [r.lookup.path] : []) ?? NaN);
          // An odd answer keeps the last known number and says so.
          return Number.isFinite(n) ? { stockSms: n, stockError: null, stockFailingSince: null } : { stockError: 'The provider did not say how many SMS are left', stockFailingSince: failing };
        },
        (err: Error) => ({ stockError: err.message.slice(0, 200), stockFailingSince: failing }),
      );
      await this.db.asSystem((tx) => tx.update(platformSmsGateways).set({ ...patch, stockCheckedAt: new Date(), updatedAt: sql`updated_at` }).where(eq(platformSmsGateways.id, p.id)));
    }
  }

  private async rows(): Promise<Row[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.rows;
    const rows = await this.db.asSystem((tx) => tx.select().from(platformSmsGateways).where(eq(platformSmsGateways.enabled, true)).orderBy(asc(platformSmsGateways.priority)));
    this.cache = { rows, at: Date.now() };
    return rows;
  }

  private async attempt(r: Row, v: { to: string; message: string; sender: string | null; ref: string }): Promise<PlatformSendAttempt> {
    const preset = presetByKey(r.provider);
    if (!preset) return { ok: false, provider: r.provider, gatewayId: r.id, providerMessageId: null, costKes: null, error: 'Unknown provider', ambiguous: false };
    const res = await this.client.send(preset.spec, { to: v.to, message: v.message, sender: r.senderId ?? v.sender, ref: v.ref, config: r.config, secrets: this.secretsOf(r) });
    await this.health(r, res.ok, res.reason);
    return { ok: res.ok, provider: r.provider, gatewayId: r.id, providerMessageId: res.providerMessageId, costKes: null, error: res.ok ? null : (res.reason ?? 'failed'), ambiguous: !res.ok && res.ambiguous };
  }

  /** Writes only on a change of state, so a healthy provider costs no write per message. */
  private async health(r: Row, ok: boolean, error: string | null) {
    if (ok && r.consecutiveFailures === 0 && r.lastOkAt && Date.now() - r.lastOkAt.getTime() < 3_600_000) return;
    const failures = ok ? 0 : r.consecutiveFailures + 1;
    const patch = ok
      ? { consecutiveFailures: 0, cooldownUntil: null, lastOkAt: new Date() }
      : {
          consecutiveFailures: failures,
          cooldownUntil: failures >= FAILURES_BEFORE_COOLDOWN ? new Date(Date.now() + COOLDOWN_MS) : null,
          lastError: (error ?? 'failed').slice(0, 300),
          lastErrorAt: new Date(),
        };
    Object.assign(r, patch);
    await this.db
      .asSystem((tx) => tx.update(platformSmsGateways).set({ ...patch, updatedAt: sql`updated_at` }).where(eq(platformSmsGateways.id, r.id)))
      .catch((err: Error) => this.logger.warn({ gateway: r.id, err: err.message }, 'Could not record SMS provider health'));
  }

  /**
   * Tries every provider until one accepts the message; each attempt goes to `onAttempt` for the
   * delivery log. Returns the successful attempt, or null when every provider failed. When one does
   * not answer, it may have sent the SMS: only a code goes on to the next (`evenIfUnsure`), anything
   * else stops there and that attempt is returned with `ok: false`.
   */
  async send(
    msg: { to: string; message: string; senderId: string | null; ref: string; evenIfUnsure?: boolean },
    onAttempt: (a: PlatformSendAttempt, n: number) => Promise<void>,
  ): Promise<PlatformSendAttempt | null> {
    const now = Date.now();
    const all = await this.rows();
    const resting = (r: Row) => !!r.cooldownUntil && r.cooldownUntil.getTime() > now;
    const ordered = [...all.filter((r) => !resting(r)), ...all.filter(resting)];
    let n = 0;
    for (const r of ordered) {
      n++;
      const a = await this.attempt(r, { to: msg.to, message: msg.message, sender: msg.senderId, ref: msg.ref });
      if (a.ok) a.costKes = r.costKesPerSegment;
      await onAttempt(a, n);
      if (a.ok || (a.ambiguous && !msg.evenIfUnsure)) return a;
      this.logger.warn({ provider: r.provider, err: a.error }, 'Platform SMS provider failed, trying the next');
    }
    // Last resort: the environment provider (Africa's Talking).
    n++;
    try {
      const res = await this.fallback.send({ to: msg.to, message: msg.message, senderId: msg.senderId });
      const a: PlatformSendAttempt = { ok: true, provider: this.fallback.name, gatewayId: null, providerMessageId: res.providerMessageId ?? null, costKes: env.PLATFORM_SMS_FALLBACK_COST_KES, error: null, ambiguous: false };
      await onAttempt(a, n);
      return a;
    } catch (err) {
      const a: PlatformSendAttempt = { ok: false, provider: this.fallback.name, gatewayId: null, providerMessageId: null, costKes: null, error: err instanceof Error ? err.message.slice(0, 300) : 'send failed', ambiguous: maybeReached(err) };
      await onAttempt(a, n);
      return a.ambiguous && !msg.evenIfUnsure ? a : null;
    }
  }
}
