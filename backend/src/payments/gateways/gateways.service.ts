import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import { offlinePayMethods, paymentGateways, payments, type GatewayProvider } from '../../database/schema';
import { decryptSecret, encryptSecret, randomAlnum } from '../../common/crypto';
import { AppError, badRequest, notFound } from '../../common/errors';
import { env } from '../../config/env';
import { PaymentLedger, noNotices, splitAmount } from '../payment-ledger.service';
import { ReversalsService } from '../reversals.service';
import { ADAPTERS, GATEWAYS, GatewayError, OFFLINE_KINDS, gatewayInfo, refsFromWebhook, type Config, type Secrets, type StartResult } from './gateway-providers';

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
}

export interface SaveGateway {
  enabled?: boolean;
  label?: string | null;
  /** Blank or missing fields keep the saved value. */
  secrets?: Record<string, string>;
  config?: Record<string, string | number | null>;
}

type Row = typeof paymentGateways.$inferSelect;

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
    const rows = await this.db.withTenant(tenantId, (tx) => tx.select().from(paymentGateways));
    return GATEWAYS.map((g) => this.view(g.id, rows.find((r) => r.provider === g.id)));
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
    return this.view(provider, row);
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
    return rows.map((r) => {
      const info = gatewayInfo(r.provider);
      return { provider: r.provider, name: info.name, label: r.label ?? info.defaultLabel, pays: info.pays, currency: r.provider === 'paypal' ? 'USD' : 'KES', kesPerUsd: r.provider === 'paypal' ? Number(r.config.kesPerUsd) || null : null };
    });
  }

  async assertEnabled(tenantId: string, provider: GatewayProvider): Promise<Row> {
    const r = await this.row(tenantId, provider).catch(() => null);
    if (!r?.enabled) throw badRequest('GATEWAY_NOT_ENABLED', 'This payment method is not available');
    return r;
  }

  /** Opens the provider's checkout for a payment row we already created. */
  async start(
    tenantId: string,
    provider: GatewayProvider,
    input: { paymentId: string; amountKes: number; email: string; phone: string; name: string; description: string; ispName: string; returnOrigin: string },
  ): Promise<StartResult> {
    const r = await this.assertEnabled(tenantId, provider);
    const back = `${input.returnOrigin}/pay/return?payment=${input.paymentId}`;
    const res = await ADAPTERS[provider].start(this.secretsOf(r), r.config, {
      reference: `np_${input.paymentId.replace(/-/g, '')}`,
      amountKes: input.amountKes,
      email: input.email,
      phone: input.phone,
      name: input.name,
      description: input.description,
      ispName: input.ispName,
      returnUrl: back,
      cancelUrl: `${back}&cancelled=1`,
      webhookUrl: webhookUrlOf(r.webhookToken),
    });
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

  /** Webhook or IPN from any provider: find the checkout it names and verify it. */
  async webhook(token: string, body: unknown, query: Record<string, unknown>) {
    if (!/^[A-Za-z0-9]{16,64}$/.test(token)) return { ok: false };
    const gw = await this.db.asSystem(async (tx) => (await tx.select().from(paymentGateways).where(eq(paymentGateways.webhookToken, token)))[0]);
    if (!gw) return { ok: false };
    const refs = refsFromWebhook(body, query).slice(0, 5);
    for (const ref of refs) {
      const p = await this.db.withTenant(gw.tenantId, async (tx) =>
        (await tx.select({ id: payments.id }).from(payments).where(and(eq(payments.checkoutRequestId, ref), eq(payments.provider, gw.provider))))[0],
      );
      if (p) await this.verify(gw.tenantId, p.id, true);
    }
    return { ok: true };
  }
}
