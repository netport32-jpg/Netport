import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../../database/database.service';
import { offlinePayMethods, paymentGateways, payments, tenantCollectionAccounts, type GatewayProvider } from '../../database/schema';
import { decryptSecret, encryptSecret, last4, randomAlnum, randomToken } from '../../common/crypto';
import { AppError, badRequest, notFound } from '../../common/errors';
import { env } from '../../config/env';
import { callbackUrlsFor } from '../../tenancy/tenant-settings.service';
import { standInEmail, withPayerEmail } from '../payer-email';
import { PaymentLedger, noNotices, splitAmount } from '../payment-ledger.service';
import { ReversalsService } from '../reversals.service';
import { ADAPTERS, GATEWAYS, GatewayError, NEEDS_EMAIL, OFFLINE_KINDS, gatewayInfo, refsFromWebhook, type Config, type Secrets, type StartResult } from './gateway-providers';

export interface GatewayView {
  provider: GatewayProvider;
  configured: boolean;
  enabled: boolean;
  label: string | null;
  config: Config;
  secretsHint: string | null;
  webhookUrl: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** Paystack only: M-Pesa prompts sent with the same key. */
  prompt?: { configured: boolean; enabled: boolean };
}

export interface SaveGateway {
  enabled?: boolean;
  label?: string | null;
  /** Blank or missing fields keep the saved value. */
  secrets?: Record<string, string>;
  config?: Record<string, string | number | null>;
}

type Row = typeof paymentGateways.$inferSelect;
type Account = typeof tenantCollectionAccounts.$inferSelect;

/** The provider was down when we looked: no reason to take the method away from customers. */
const isOutage = (error: string) => /could not (be reached|check)|HTTP 5\d\d/i.test(error);

/** Why customers do not see a connected provider; null when they do. */
export function hiddenReason(r: Pick<Row, 'provider' | 'enabled' | 'config' | 'lastError'>): string | null {
  if (!r.enabled) return 'Switched off';
  if (r.provider === 'paypal' && !(Number(r.config.kesPerUsd) > 0)) return 'Set the shillings-per-dollar rate first';
  if (r.lastError && !isOutage(r.lastError)) return `The last check failed. ${r.lastError}`;
  return null;
}

const webhookUrlOf = (token: string) => `${env.API_PUBLIC_URL.replace(/\/$/, '')}/webhooks/gateways/${token}`;
/** Pesapal's IPN also names an exact URL; the same one serves every provider. */
const invalid = (msg: string) => new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'GATEWAY_CREDENTIALS_INVALID', msg);

/**
 * Online payment methods (hosted checkout). The ISP connects its own account; money settles to
 * the ISP, never through NetPort. A checkout is credited only on the provider's own word.
 */
@Injectable()
export class GatewaysService {
  private readonly logger = new Logger(GatewaysService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly reversals: ReversalsService,
  ) {}

  catalog() {
    return GATEWAYS;
  }

  private paystackAccounts(tx: Tx, tenantId: string): Promise<Account[]> {
    return tx
      .select()
      .from(tenantCollectionAccounts)
      .where(and(eq(tenantCollectionAccounts.tenantId, tenantId), eq(tenantCollectionAccounts.type, 'paystack')))
      .orderBy(desc(tenantCollectionAccounts.isDefault), asc(tenantCollectionAccounts.createdAt));
  }

  private viewWithPrompt(provider: GatewayProvider, r: Row | undefined, accounts: Account[]): GatewayView {
    const v = this.view(provider, r);
    if (provider !== 'paystack') return v;
    const keyed = accounts.filter((a) => a.paystackSecretKeyEnc);
    return {
      ...v,
      prompt: { configured: keyed.length > 0, enabled: keyed.some((a) => a.isActive && a.collectionMode === 'stk_live') },
      // Paystack keeps one address per account. This one is signed and serves prompts and pages.
      webhookUrl: keyed[0] ? callbackUrlsFor(keyed[0].webhookToken).paystack : v.webhookUrl,
    };
  }

  private view(provider: GatewayProvider, r: Row | undefined): GatewayView {
    return {
      provider,
      configured: !!r,
      enabled: r?.enabled ?? false,
      label: r?.label ?? null,
      config: r ? Object.fromEntries(Object.entries(r.config).filter(([k]) => !k.startsWith('ipn'))) : {},
      secretsHint: r?.secretsHint ?? null,
      webhookUrl: r && gatewayInfo(provider).webhookHelp ? webhookUrlOf(r.webhookToken) : null,
      lastCheckedAt: r?.lastCheckedAt?.toISOString() ?? null,
      lastError: r?.lastError ?? null,
    };
  }

  async list(tenantId: string): Promise<GatewayView[]> {
    const [rows, accounts] = await this.db.withTenant(tenantId, async (tx) => [await tx.select().from(paymentGateways), await this.paystackAccounts(tx, tenantId)] as const);
    return GATEWAYS.map((g) => this.viewWithPrompt(g.id, rows.find((r) => r.provider === g.id), accounts));
  }

  private secretsOf(r: Row): Secrets {
    return JSON.parse(decryptSecret(r.secretsEnc, r.tenantId)) as Secrets;
  }

  /** Checks the credentials with the provider, then saves them. */
  async save(tenantId: string, provider: GatewayProvider, input: SaveGateway): Promise<GatewayView> {
    const info = gatewayInfo(provider);
    const [existing] = await this.db.withTenant(tenantId, (tx) =>
      tx.select().from(paymentGateways).where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, provider))),
    );
    const secrets: Secrets = existing ? this.secretsOf(existing) : {};
    const config: Config = { ...(existing?.config ?? {}) };
    const accounts = provider === 'paystack' ? await this.db.withTenant(tenantId, (tx) => this.paystackAccounts(tx, tenantId)) : [];
    const keyOf = (a: Account) => (a.paystackSecretKeyEnc ? decryptSecret(a.paystackSecretKeyEnc, tenantId) : null);
    const oldKey = secrets.secretKey;
    if (provider === 'paystack' && !existing) {
      // One Paystack account: the key already saved for prompts opens the payment page too.
      const shared = accounts.map(keyOf).find(Boolean);
      if (shared) secrets.secretKey = shared;
    }
    for (const f of info.fields) {
      if (f.secret) {
        const v = input.secrets?.[f.key]?.trim();
        if (v) secrets[f.key] = v;
      } else if (input.config && f.key in input.config) {
        const v = input.config[f.key];
        config[f.key] = f.type === 'number' ? (v === null || v === '' ? null : Number(v)) : v === null ? null : String(v).trim();
      }
      const has = f.secret ? !!secrets[f.key] : config[f.key] !== undefined && config[f.key] !== null && config[f.key] !== '';
      if (f.required && !has) throw badRequest('GATEWAY_FIELD_REQUIRED', `${info.name}: ${f.label} is required`);
      if (f.options && has && !f.options.some((o) => o.value === config[f.key])) throw badRequest('GATEWAY_FIELD_INVALID', `${info.name}: choose a ${f.label.toLowerCase()}`);
      if (f.type === 'number' && has && !(Number(config[f.key]) > 0)) throw badRequest('GATEWAY_FIELD_INVALID', `${info.name}: ${f.label} must be a positive number`);
    }
    const changedKeys = !existing || info.fields.some((f) => (f.secret ? !!input.secrets?.[f.key]?.trim() : f.key === 'mode' && input.config?.mode !== undefined && input.config.mode !== existing.config.mode));
    if (changedKeys || input.config) {
      try {
        await ADAPTERS[provider].test(secrets, config);
      } catch (err) {
        throw invalid(err instanceof GatewayError ? `${err.message}. Check the keys and the mode (live or test).` : `${info.name} did not accept these details`);
      }
    }
    const main = secrets[info.fields.find((f) => f.secret)!.key] ?? '';
    const values = {
      enabled: input.enabled ?? existing?.enabled ?? true,
      label: input.label !== undefined ? input.label?.trim() || null : (existing?.label ?? null),
      config,
      secretsEnc: encryptSecret(JSON.stringify(secrets), tenantId),
      secretsHint: main.slice(-4),
      lastCheckedAt: new Date(),
      lastError: null,
      updatedAt: new Date(),
    };
    const [row] = await this.db.withTenant(tenantId, (tx) =>
      existing
        ? tx.update(paymentGateways).set(values).where(eq(paymentGateways.id, existing.id)).returning()
        : tx
            .insert(paymentGateways)
            .values({ tenantId, provider, webhookToken: randomAlnum(32), sort: GATEWAYS.findIndex((g) => g.id === provider), ...values })
            .returning(),
    );
    if (oldKey && secrets.secretKey !== oldKey) {
      // The same key was sending prompts: it changes there as well.
      for (const a of accounts.filter((x) => keyOf(x) === oldKey)) {
        await this.db.withTenant(tenantId, (tx) =>
          tx
            .update(tenantCollectionAccounts)
            .set({ paystackSecretKeyEnc: encryptSecret(secrets.secretKey, tenantId), paystackSecretKeyLast4: last4(secrets.secretKey) })
            .where(eq(tenantCollectionAccounts.id, a.id)),
        );
      }
    }
    return this.viewWithPrompt(provider, row, accounts);
  }

  /** M-Pesa prompts through the connected Paystack account, on or off. */
  async setPaystackPrompt(tenantId: string, enabled: boolean): Promise<GatewayView> {
    await this.db.withTenant(tenantId, async (tx) => {
      const accounts = await this.paystackAccounts(tx, tenantId);
      if (!enabled) {
        for (const a of accounts) await tx.update(tenantCollectionAccounts).set({ isActive: false }).where(eq(tenantCollectionAccounts.id, a.id));
        return;
      }
      const keyed = accounts.filter((a) => a.paystackSecretKeyEnc);
      for (const a of keyed) await tx.update(tenantCollectionAccounts).set({ isActive: true, collectionMode: 'stk_live' }).where(eq(tenantCollectionAccounts.id, a.id));
      if (keyed.length) return;
      const [gw] = await tx.select().from(paymentGateways).where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, 'paystack')));
      if (!gw) throw notFound('Payment method', 'GATEWAY_NOT_FOUND');
      const key = this.secretsOf(gw).secretKey;
      const secret = { paystackSecretKeyEnc: encryptSecret(key, tenantId), paystackSecretKeyLast4: last4(key) };
      if (accounts[0]) {
        await tx.update(tenantCollectionAccounts).set({ ...secret, isActive: true, collectionMode: 'stk_live' }).where(eq(tenantCollectionAccounts.id, accounts[0].id));
        return;
      }
      const [any] = await tx.select({ id: tenantCollectionAccounts.id }).from(tenantCollectionAccounts).where(eq(tenantCollectionAccounts.tenantId, tenantId)).limit(1);
      await tx.insert(tenantCollectionAccounts).values({
        tenantId,
        type: 'paystack',
        displayName: 'Paystack',
        collectionMode: 'stk_live',
        webhookToken: randomToken(24),
        isDefault: !any,
        ...secret,
      });
    });
    return (await this.list(tenantId)).find((v) => v.provider === 'paystack')!;
  }

  async setEnabled(tenantId: string, provider: GatewayProvider, enabled: boolean): Promise<GatewayView> {
    const [row] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .update(paymentGateways)
        .set({ enabled, updatedAt: new Date() })
        .where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, provider)))
        .returning(),
    );
    if (!row) throw notFound('Payment method', 'GATEWAY_NOT_FOUND');
    return this.view(provider, row);
  }

  async remove(tenantId: string, provider: GatewayProvider) {
    await this.db.withTenant(tenantId, (tx) => tx.delete(paymentGateways).where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, provider))));
    return { success: true as const };
  }

  async test(tenantId: string, provider: GatewayProvider) {
    const r = await this.row(tenantId, provider);
    const started = Date.now();
    let error: string | null = null;
    try {
      await ADAPTERS[provider].test(this.secretsOf(r), r.config);
    } catch (err) {
      error = err instanceof GatewayError ? err.message : 'Could not check';
    }
    await this.db.withTenant(tenantId, (tx) => tx.update(paymentGateways).set({ lastCheckedAt: new Date(), lastError: error }).where(eq(paymentGateways.id, r.id)));
    return { ok: !error, error, ms: Date.now() - started };
  }

  private async row(tenantId: string, provider: GatewayProvider): Promise<Row> {
    const [r] = await this.db.withTenant(tenantId, (tx) =>
      tx.select().from(paymentGateways).where(and(eq(paymentGateways.tenantId, tenantId), eq(paymentGateways.provider, provider))),
    );
    if (!r) throw notFound('Payment method', 'GATEWAY_NOT_FOUND');
    return r;
  }

  /** What a subscriber may choose at checkout. */
  async enabledFor(tenantId: string) {
    const rows = await this.db.withTenant(tenantId, (tx) => tx.select().from(paymentGateways).where(eq(paymentGateways.enabled, true)).orderBy(paymentGateways.sort));
    return rows.filter((r) => !hiddenReason(r)).map((r) => {
      const info = gatewayInfo(r.provider);
      return { provider: r.provider, name: info.name, label: r.label ?? info.defaultLabel, pays: info.pays, currency: r.provider === 'paypal' ? 'USD' : 'KES', kesPerUsd: r.provider === 'paypal' ? Number(r.config.kesPerUsd) || null : null };
    });
  }

  async assertEnabled(tenantId: string, provider: GatewayProvider): Promise<Row> {
    const r = await this.row(tenantId, provider).catch(() => null);
    if (!r || hiddenReason(r)) throw badRequest('GATEWAY_NOT_ENABLED', 'This payment method is not available');
    return r;
  }

  /** Opens the provider's checkout for a payment row we already created. */
  async start(
    tenantId: string,
    provider: GatewayProvider,
    input: { paymentId: string; amountKes: number; email: string | null; accountNumber: string; ispSlug: string; phone: string; name: string; description: string; ispName: string; returnOrigin: string },
  ): Promise<StartResult> {
    const r = await this.assertEnabled(tenantId, provider);
    const back = `${input.returnOrigin}/pay/return?payment=${input.paymentId}`;
    const base = {
      reference: `np_${input.paymentId.replace(/-/g, '')}`,
      amountKes: input.amountKes,
      phone: input.phone,
      name: input.name,
      description: input.description,
      ispName: input.ispName,
      returnUrl: back,
      cancelUrl: `${back}&cancelled=1`,
      webhookUrl: webhookUrlOf(r.webhookToken),
    };
    const instead = NEEDS_EMAIL.has(provider) ? standInEmail(input.accountNumber, input.ispSlug) : null;
    const res = await withPayerEmail(input.email, instead, (email) => ADAPTERS[provider].start(this.secretsOf(r), r.config, { ...base, email }));
    if (res.configPatch) {
      await this.db.withTenant(tenantId, (tx) => tx.update(paymentGateways).set({ config: { ...r.config, ...res.configPatch } }).where(eq(paymentGateways.id, r.id)));
    }
    return res;
  }

  /**
   * Asks the provider about one checkout and settles it. 'final' once paid, failed or not ours;
   * 'pending' while the customer may still be paying. `told`: the provider sent a message, so a
   * credited payment is asked about too, because it may have been reversed.
   */
  async verify(tenantId: string, paymentId: string, told = false): Promise<'final' | 'pending'> {
    const p = await this.db.withTenant(tenantId, async (tx) => (await tx.select().from(payments).where(eq(payments.id, paymentId)))[0]);
    if (!p || p.method !== 'checkout' || !p.checkoutRequestId) return 'final';
    const open = ['pending', 'processing', 'expired'].includes(p.status) && !p.creditedAt;
    if (!open && !(told && p.creditedAt && p.status === 'success')) return 'final';
    const provider = p.provider as GatewayProvider;
    const r = await this.row(tenantId, provider).catch(() => null);
    if (!r) return 'pending';
    let v;
    try {
      v = await ADAPTERS[provider].verify(this.secretsOf(r), r.config, p.checkoutRequestId);
    } catch (err) {
      this.logger.warn({ paymentId, provider, err: (err as Error).message }, 'Checkout verify error');
      return 'pending';
    }
    if (v.state === 'pending') return 'pending';
    const notices = noNotices();
    await this.db.withTenant(tenantId, async (tx) => {
      const row = await this.ledger.lock(tx, paymentId);
      if (row?.creditedAt && v.state === 'reversed') {
        await this.reversals.applyProviderReversal(tx, row.id, { reference: `reversed:${row.checkoutRequestId}`, amount: null, reason: `Reversed by ${gatewayInfo(provider).name}` }, notices);
        return;
      }
      if (!row || row.creditedAt) return;
      if (v.state === 'failed' || v.state === 'reversed') {
        if (row.status !== 'expired') await this.ledger.fail(tx, paymentId, 'failed', v.message ?? 'Not paid');
        return;
      }
      const charged = (row.raw as { charged?: { currency: string; amount: number } } | null)?.charged ?? { currency: 'KES', amount: row.amount };
      const currency = (v.currency ?? '').toUpperCase();
      if (currency !== charged.currency || (v.amount ?? 0) + 0.005 < charged.amount) {
        // Paid, but not what we asked for: staff decide.
        await tx.update(payments).set({ status: 'pending_approval', failureReason: `Paid ${currency} ${v.amount}, expected ${charged.currency} ${charged.amount}` }).where(eq(payments.id, paymentId));
        await this.ledger.event(tx, row, 'checkout_amount_mismatch', 'pending_approval', { currency, amount: v.amount, expected: charged });
        return;
      }
      const received = currency === 'KES' ? splitAmount(v.amount ?? row.amount) : { amount: row.amount, cents: null };
      const r2 = await this.ledger.confirm(tx, paymentId, {
        amountReceived: received.amount,
        amountCents: received.cents,
        receipt: v.receipt ?? null,
        paidAt: v.paidAt ?? new Date(),
        raw: { gateway: provider, providerAmount: v.amount, providerCurrency: currency },
      });
      if (r2.outcome === 'credited') notices.credited.push(r2);
    });
    await this.ledger.deliver(tenantId, notices);
    return 'final';
  }

  // ---------- Pay outside the app ----------

  offlineCatalog() {
    return OFFLINE_KINDS;
  }

  listOffline(tenantId: string, onlyEnabled = false) {
    return this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(offlinePayMethods)
        .where(onlyEnabled ? eq(offlinePayMethods.enabled, true) : undefined)
        .orderBy(offlinePayMethods.sort, offlinePayMethods.createdAt),
    );
  }

  async saveOffline(
    tenantId: string,
    id: string | null,
    b: { kind: string; label?: string | null; number: string; accountName?: string | null; reference?: string | null; instructions?: string | null; enabled?: boolean },
  ) {
    const kind = OFFLINE_KINDS.find((k) => k.id === b.kind);
    if (!kind) throw badRequest('PAY_METHOD_INVALID', 'Unknown payment method');
    const values = {
      kind: kind.id,
      label: b.label?.trim() || kind.name,
      number: b.number.trim(),
      accountName: b.accountName?.trim() || null,
      reference: b.reference?.trim() || null,
      instructions: b.instructions?.trim() || null,
      enabled: b.enabled ?? true,
      updatedAt: new Date(),
    };
    return this.db.withTenant(tenantId, async (tx) => {
      if (id) {
        const [r] = await tx.update(offlinePayMethods).set(values).where(eq(offlinePayMethods.id, id)).returning();
        if (!r) throw notFound('Payment method', 'PAY_METHOD_NOT_FOUND');
        return r;
      }
      const existing = await tx.select({ id: offlinePayMethods.id }).from(offlinePayMethods);
      if (existing.length >= 30) throw badRequest('PAY_METHOD_LIMIT', 'Up to 30 ways to pay');
      const [r] = await tx.insert(offlinePayMethods).values({ tenantId, sort: existing.length, ...values }).returning();
      return r;
    });
  }

  async removeOffline(tenantId: string, id: string) {
    await this.db.withTenant(tenantId, (tx) => tx.delete(offlinePayMethods).where(eq(offlinePayMethods.id, id)));
    return { success: true as const };
  }

  /** For the customer: details with {account} filled in. */
  async offlineFor(tenantId: string, accountNumber: string) {
    const rows = await this.listOffline(tenantId, true);
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      label: r.label,
      group: OFFLINE_KINDS.find((k) => k.id === r.kind)?.group ?? 'In person',
      number: r.number,
      accountName: r.accountName,
      reference: r.reference ? r.reference.replace(/\{account\}/gi, accountNumber) : null,
      instructions: r.instructions,
    }));
  }

  /** Webhook or IPN from any provider: verifies the checkout it names. Answers with the phone prompts it names, for the caller to check. */
  async webhook(token: string, body: unknown, query: Record<string, unknown>): Promise<{ tenantId: string; prompts: string[] } | null> {
    if (!/^[A-Za-z0-9]{16,64}$/.test(token)) return null;
    const gw = await this.db.asSystem(async (tx) => (await tx.select().from(paymentGateways).where(eq(paymentGateways.webhookToken, token)))[0]);
    if (!gw) return null;
    const prompts: string[] = [];
    const refs = refsFromWebhook(body, query).slice(0, 5);
    for (const ref of refs) {
      const p = await this.db.withTenant(gw.tenantId, async (tx) =>
        (await tx.select({ id: payments.id, method: payments.method }).from(payments).where(and(eq(payments.checkoutRequestId, ref), eq(payments.provider, gw.provider))))[0],
      );
      if (p?.method === 'stk') prompts.push(p.id);
      else if (p) await this.verify(gw.tenantId, p.id, true);
    }
    return { tenantId: gw.tenantId, prompts };
  }
}
