import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { badRequest, conflict, notFound, tooMany } from '../common/errors';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  platformInvoices,
  platformPayments,
  platformPlans,
  staffUsers,
  tenants,
  type PlatformPaymentKind,
  type PlatformPaymentProvider,
  type TenantPlanTier,
} from '../database/schema';
import { MessagingCreditsService } from '../messaging/messaging-credits.service';
import { clampDescription, clampReference, DarajaClient } from '../payments/mpesa/daraja.client';
import { PaystackClient, PaystackError } from '../payments/paystack/paystack.client';
import { verifyPaystackSignature } from '../payments/paystack/paystack-signature';
import { env } from '../config/env';
import { parseDarajaTime, type StkCallbackBody } from '../payments/mpesa/callbacks.service';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { PlatformReceivingService } from './platform-receiving.service';
import { PlatformLifecycleService } from './platform-lifecycle.service';
import { prepayQuote, SaasInvoicingService, type PrepayMonths } from './saas-invoicing.service';
import { AssistantCreditsService } from '../assistant/credits.service';
import { computePlatformFeeKes, currentNairobiMonthStart, resolveTenantBilling } from './saas-billing.rules';

type PaymentRow = typeof platformPayments.$inferSelect;

/** What an ISP is paying NetPort for. */
export type PayFor =
  | { kind: 'saas_invoice'; invoiceId: string }
  | { kind: 'sms_credits'; segments?: number; amountKes?: number }
  | { kind: 'plan_start'; planTier: TenantPlanTier }
  | { kind: 'ai_credits'; amountKes: number }
  | { kind: 'prepay'; months: PrepayMonths };

interface Quote {
  kind: PlatformPaymentKind;
  invoiceId: string | null;
  segments: number | null;
  amountKes: number;
  planTier?: TenantPlanTier;
  label: string;
  accountRef: string;
  description: string;
  /** Kept on the payment row: what to do once it is confirmed. */
  extra?: Record<string, unknown>;
}

const rawOf = (q: { planTier?: TenantPlanTier; extra?: Record<string, unknown> }) =>
  q.planTier || q.extra ? { ...(q.planTier ? { planTier: q.planTier } : {}), ...(q.extra ?? {}) } : null;

export const MIN_SMS_TOPUP_KES = 50;
export const MIN_AI_TOPUP_KES = 100;

/**
 * Extra credit for buying more at once: ISPs feel the reward, and NetPort gets the cash up front.
 * SMS has the wider margin (we buy around KES 0.25-0.35 and sell from 0.60), so its bonus is bigger.
 */
const SMS_BONUS: readonly [number, number][] = [[10_000, 0.1], [5_000, 0.06], [1_000, 0.03]];
const AI_BONUS: readonly [number, number][] = [[10_000, 0.08], [5_000, 0.05], [2_000, 0.02]];
export const bonusRate = (table: readonly [number, number][], kes: number) => table.find(([min]) => kes >= min)?.[1] ?? 0;
export const BONUS_TABLES = { sms: SMS_BONUS, ai: AI_BONUS };
/** M-Pesa usually calls back within a minute; after this, ask it directly. */
const STK_QUERY_AFTER_MS = 25_000;
const REF_PREFIX: Record<PlatformPaymentKind, string> = { saas_invoice: 'inv', sms_credits: 'sms', plan_start: 'pln', ai_credits: 'ai', prepay: 'pre' };
/** Paystack references NetPort creates for its own invoices, SMS credits and plan starts. */
export const CHECKOUT_REFERENCE = /^np_(inv|sms|pln|ai)_[0-9a-f]{18}$/;

const invoiceMethodOf = (provider: PlatformPaymentProvider) =>
  provider === 'bank' ? ('bank' as const) : provider === 'mpesa' ? ('mpesa' as const) : provider === 'paystack' ? ('card' as const) : ('manual' as const);

function toDto(p: PaymentRow, tenantName?: string) {
  return {
    id: p.id,
    tenantId: p.tenantId,
    tenantName,
    kind: p.kind,
    invoiceId: p.invoiceId ?? undefined,
    status: p.status,
    method: p.method,
    provider: p.provider,
    amountKes: p.amountKes,
    segments: p.segments ?? undefined,
    providerReceipt: p.providerReceipt ?? undefined,
    checkoutRequestId: p.checkoutRequestId ?? undefined,
    phone: p.phone ?? undefined,
    note: p.note ?? undefined,
    paidAt: p.paidAt?.toISOString(),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

@Injectable()
export class PlatformPaymentsService {
  private readonly logger = new Logger(PlatformPaymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly receiving: PlatformReceivingService,
    private readonly lifecycle: PlatformLifecycleService,
    private readonly credits: MessagingCreditsService,
    private readonly daraja: DarajaClient,
    private readonly audit: AuditService,
    private readonly paystack: PaystackClient,
    private readonly invoicing: SaasInvoicingService,
    private readonly aiCredits: AssistantCreditsService,
  ) {}

  /**
   * What a payment is for and how much it is. Every way of paying (Paystack, M-Pesa prompt,
   * a transfer the ISP tells us about) prices it here, so they can never disagree.
   */
  async quote(tenantId: string, f: PayFor): Promise<Quote> {
    if (f.kind === 'saas_invoice') {
      const [inv] = await this.db.asSystem((tx) =>
        tx.select().from(platformInvoices).where(and(eq(platformInvoices.id, f.invoiceId), eq(platformInvoices.tenantId, tenantId))).limit(1),
      );
      if (!inv) throw notFound('Invoice', 'INVOICE_NOT_FOUND');
      if (!['open', 'overdue'].includes(inv.status)) throw conflict('INVOICE_NOT_PAYABLE', 'Invoice is already settled or void');
      return { kind: 'saas_invoice', invoiceId: inv.id, segments: null, amountKes: inv.amountKes, label: `NetPort invoice ${inv.number}`, accountRef: inv.number, description: `NetPort ${inv.number}` };
    }
    if (f.kind === 'sms_credits') {
      const { priceKesPerSegment } = await this.credits.getBalance(tenantId);
      const price = Math.max(0.01, priceKesPerSegment);
      // Bonus SMS on bigger top-ups; the price the ISP sees per SMS never changes.
      const withBonus = (base: number, kes: number) => base + Math.floor(base * bonusRate(SMS_BONUS, kes));
      if (f.amountKes !== undefined) {
        const amountKes = Math.floor(f.amountKes);
        if (amountKes < MIN_SMS_TOPUP_KES) throw badRequest('TOPUP_TOO_SMALL', `The smallest top-up is KES ${MIN_SMS_TOPUP_KES}`);
        const segments = withBonus(Math.floor(amountKes / price + 1e-9), amountKes);
        return { kind: 'sms_credits', invoiceId: null, segments, amountKes, label: `${segments} SMS credits (KES ${amountKes})`, accountRef: 'SMSCREDITS', description: 'SMS credits' };
      }
      const wanted = Math.floor(f.segments ?? 0);
      if (wanted < 1) throw badRequest('INVALID_SEGMENTS', 'Segments must be at least 1');
      const amountKes = Math.max(MIN_SMS_TOPUP_KES, Math.ceil(wanted * price - 1e-9));
      const segments = withBonus(Math.floor(amountKes / price + 1e-9), amountKes);
      return { kind: 'sms_credits', invoiceId: null, segments, amountKes, label: `${segments} SMS credits`, accountRef: 'SMSCREDITS', description: 'SMS credits' };
    }
    if (f.kind === 'ai_credits') {
      const amountKes = Math.floor(f.amountKes);
      if (amountKes < MIN_AI_TOPUP_KES) throw badRequest('TOPUP_TOO_SMALL', `The smallest top-up is KES ${MIN_AI_TOPUP_KES}`);
      // 1 credit = KES 0.01, plus the bonus for bigger top-ups.
      const credits = amountKes * 100 + Math.floor(amountKes * 100 * bonusRate(AI_BONUS, amountKes));
      return { kind: 'ai_credits', invoiceId: null, segments: credits, amountKes, label: `Assistant credits (KES ${amountKes})`, accountRef: 'AICREDITS', description: 'Assistant credits' };
    }
    if (f.kind === 'prepay') {
      const p = await this.db.asSystem(async (tx) => {
        const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
        if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
        if (t.status === 'trial') throw conflict('ON_TRIAL', 'Start your plan first; paying ahead is for ISPs already on a plan.');
        const base = await this.invoicing.prepayBaseKes(tx, t);
        if (base < 1) throw conflict('NOTHING_TO_PAY', 'Your plan has no monthly amount yet, so there is nothing to pay ahead.');
        return { ...prepayQuote(base, f.months), planTier: t.planTier, slug: t.slug };
      });
      return {
        kind: 'prepay',
        invoiceId: null,
        segments: p.creditKes,
        amountKes: p.payKes,
        planTier: p.planTier,
        label: `${p.months} months of NetPort, paid ahead (KES ${p.creditKes.toLocaleString('en-KE')} of credit)`,
        accountRef: p.slug,
        description: 'NetPort paid ahead',
        extra: { months: p.months },
      };
    }
    const advance = await this.planAdvance(tenantId, f.planTier);
    return {
      kind: 'plan_start',
      invoiceId: null,
      segments: null,
      amountKes: advance.amountKes,
      planTier: f.planTier,
      label: `${advance.planName} plan, first month`,
      accountRef: advance.slug,
      description: 'NetPort plan',
    };
  }

  /**
   * Starting a plan from the free trial: the first month is paid now and comes off later bills.
   * It is the plan's monthly minimum, or a month at today's number of home customers if more.
   */
  async planAdvance(tenantId: string, planTier: TenantPlanTier) {
    return this.db.asSystem(async (tx) => {
      const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
      if (t.status !== 'trial') throw conflict('ALREADY_ON_PLAN', 'You already have a plan. Switch plans below: the change shows on your monthly bill.');
      const [started] = await tx
        .select({ id: platformPayments.id })
        .from(platformPayments)
        .where(and(eq(platformPayments.tenantId, tenantId), eq(platformPayments.kind, 'plan_start'), eq(platformPayments.status, 'success')))
        .limit(1);
      if (started) throw conflict('PLAN_ALREADY_STARTED', 'Your plan has already started.');
      const [plan] = await tx.select().from(platformPlans).where(and(eq(platformPlans.id, planTier), eq(platformPlans.isActive, true))).limit(1);
      if (!plan) throw badRequest('PLAN_UNAVAILABLE', 'That plan is not available');
      const billing = resolveTenantBilling({ ...t, planTier }, plan);
      const used = await this.invoicing.basis(tx, tenantId, currentNairobiMonthStart(), new Date());
      const amountKes = computePlatformFeeKes({ ...billing, ...used, hotspotKes: 0, collectionsKes: 0, share: 1 });
      if (amountKes < 1) throw conflict('NOTHING_TO_PAY', 'This plan has no fixed monthly amount. Choose it and it is billed at the end of the month.');
      return { amountKes, planName: plan.name, slug: t.slug, homeCustomers: used.homeSubscribers, minimumKes: billing.minimumKes };
    });
  }

  /**
   * Starts a Paystack checkout. The ISP pays on Paystack's page (card, M-Pesa, bank) and comes
   * back to the billing page, where the payment is confirmed with Paystack directly; the webhook
   * confirms it too if they close the tab.
   */
  async startCheckout(staff: StaffPrincipal, f: PayFor) {
    const secretKey = await this.receiving.paystackSecret();
    if (!secretKey) throw conflict('CHECKOUT_UNAVAILABLE', 'Card and online payment is not set up yet. Use M-Pesa or bank transfer.');
    const q = await this.quote(staff.tenantId, f);

    const [who] = await this.db.asSystem((tx) =>
      tx.select({ email: staffUsers.email }).from(staffUsers).where(eq(staffUsers.id, staff.id)).limit(1),
    );
    const reference = `np_${REF_PREFIX[q.kind]}_${randomBytes(9).toString('hex')}`;
    const [p] = await this.db.asSystem((tx) =>
      tx
        .insert(platformPayments)
        .values({
          tenantId: staff.tenantId,
          kind: q.kind,
          invoiceId: q.invoiceId,
          status: 'processing',
          method: 'checkout',
          provider: 'paystack',
          amountKes: q.amountKes,
          segments: q.segments,
          checkoutRequestId: reference,
          submittedByStaffId: staff.id,
          raw: rawOf(q),
        })
        .returning(),
    );
    const page = q.kind === 'sms_credits' ? '/admin/billing/sms' : q.kind === 'ai_credits' ? '/admin/assistant' : '/admin/billing';
    try {
      const res = await this.paystack.initialize({
        secretKey,
        amount: q.amountKes,
        email: who?.email ?? `billing+${staff.tenantId.slice(0, 8)}@${new URL(env.PUBLIC_APP_URL).hostname}`,
        reference,
        callbackUrl: `${env.PUBLIC_APP_URL.replace(/\/$/, '')}${page}?checkout=${reference}`,
        metadata: { netport_payment: p.id, tenant: staff.tenantId, purpose: q.label },
      });
      return { paymentId: p.id, reference, url: res.authorizationUrl, amountKes: q.amountKes };
    } catch (err) {
      await this.db.asSystem((tx) =>
        tx.update(platformPayments).set({ status: 'failed', raw: { ...(p.raw ?? {}), error: (err as Error).message } }).where(eq(platformPayments.id, p.id)),
      );
      throw badRequest('CHECKOUT_FAILED', err instanceof PaystackError ? err.message : 'Could not open the payment page');
    }
  }

  /** Called when the ISP returns from Paystack: asks Paystack, never trusts the URL. */
  async confirmCheckout(staff: StaffPrincipal, reference: string) {
    const [p] = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(platformPayments)
        .where(and(eq(platformPayments.checkoutRequestId, reference), eq(platformPayments.tenantId, staff.tenantId), eq(platformPayments.method, 'checkout')))
        .limit(1),
    );
    if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
    return { status: await this.reconcileCheckout(p) };
  }

  /** Paystack's event for NetPort's own account. The event only says "look"; the verify call decides. */
  async handlePaystackWebhook(input: { rawBody?: Buffer; legacySignature?: string }): Promise<'ok' | 'unauthorized'> {
    const secretKey = await this.receiving.paystackSecretForWebhook();
    if (!secretKey || !input.rawBody) return 'unauthorized';
    const sig = verifyPaystackSignature({ rawBody: input.rawBody, legacyHeader: input.legacySignature, secretKey });
    if (!sig.ok) return 'unauthorized';
    let reference = '';
    try {
      const body = JSON.parse(input.rawBody.toString('utf8')) as { data?: { reference?: unknown } };
      reference = typeof body.data?.reference === 'string' ? body.data.reference : '';
    } catch {
      return 'ok';
    }
    if (!CHECKOUT_REFERENCE.test(reference)) return 'ok';
    const [p] = await this.db.asSystem((tx) =>
      tx.select().from(platformPayments).where(and(eq(platformPayments.checkoutRequestId, reference), eq(platformPayments.method, 'checkout'))).limit(1),
    );
    if (p) await this.reconcileCheckout(p, secretKey);
    return 'ok';
  }

  private async reconcileCheckout(p: PaymentRow, key?: string): Promise<'paid' | 'pending' | 'failed'> {
    if (p.status === 'success') return 'paid';
    if (p.status === 'failed' || p.status === 'rejected') return 'failed';
    const secretKey = key ?? (await this.receiving.paystackSecretForWebhook());
    if (!secretKey) return 'pending';
    const t = await this.paystack.verify(secretKey, p.checkoutRequestId!);
    if (t.status === 'success') {
      if (t.currency !== 'KES' || t.amount < p.amountKes) {
        this.logger.warn({ paymentId: p.id, amount: t.amount, currency: t.currency }, 'Paystack amount mismatch on NetPort payment');
        await this.db.asSystem((tx) =>
          tx.update(platformPayments).set({ status: 'pending_approval', note: `Paystack reported ${t.currency} ${t.amount}; check before approving` }).where(eq(platformPayments.id, p.id)),
        );
        return 'pending';
      }
      await this.settlePayment(p.id, { receipt: t.id ? `PSK-${t.id}` : undefined, amountKes: p.amountKes, paidAt: t.paidAt ?? new Date(), methodHint: 'checkout' });
      return 'paid';
    }
    if (['failed', 'abandoned', 'reversed'].includes(t.status) && Date.now() - p.createdAt.getTime() > 60 * 60_000) {
      await this.db.asSystem((tx) => tx.update(platformPayments).set({ status: 'failed' }).where(eq(platformPayments.id, p.id)));
      return 'failed';
    }
    return t.status === 'failed' ? 'failed' : 'pending';
  }

  async list(q: { tenantId?: string; status?: PaymentRow['status']; kind?: PlatformPaymentKind } = {}) {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ p: platformPayments, tenantName: tenants.name })
        .from(platformPayments)
        .innerJoin(tenants, eq(tenants.id, platformPayments.tenantId))
        .where(
          and(
            q.tenantId ? eq(platformPayments.tenantId, q.tenantId) : undefined,
            q.status ? eq(platformPayments.status, q.status) : undefined,
            q.kind ? eq(platformPayments.kind, q.kind) : undefined,
          ),
        )
        .orderBy(desc(platformPayments.createdAt))
        .limit(500),
    );
    return rows.map((r) => toDto(r.p, r.tenantName));
  }

  async listForTenant(tenantId: string) {
    return this.list({ tenantId });
  }

  /**
   * "I paid by Paybill, Till or bank transfer": the ISP gives the code from the receipt and
   * NetPort checks it before crediting. Only for money sent outside the pay buttons.
   */
  async claim(staff: StaffPrincipal, f: PayFor, input: { provider: PlatformPaymentProvider; reference: string; note?: string }) {
    const reference = input.reference.trim().toUpperCase();
    if (input.provider !== 'mpesa' && input.provider !== 'bank') throw badRequest('INVALID_PROVIDER', 'Use mpesa or bank for claims');
    const q = await this.quote(staff.tenantId, f);
    return this.db.asSystem(async (tx) => {
      if (q.invoiceId) {
        const [inv] = await tx.select().from(platformInvoices).where(eq(platformInvoices.id, q.invoiceId)).for('update');
        if (!inv || !['open', 'overdue'].includes(inv.status)) throw conflict('INVOICE_NOT_PAYABLE', 'Invoice is already settled or void');
      }
      await this.assertReferenceUnused(tx, input.provider, reference);
      const [p] = await tx
        .insert(platformPayments)
        .values({
          tenantId: staff.tenantId,
          kind: q.kind,
          invoiceId: q.invoiceId,
          status: 'pending_approval',
          method: 'claim',
          provider: input.provider,
          amountKes: q.amountKes,
          segments: q.segments,
          providerReceipt: reference,
          note: input.note?.slice(0, 500) ?? null,
          submittedByStaffId: staff.id,
          raw: rawOf(q),
        })
        .returning();
      return toDto(p);
    });
  }

  claimInvoice(staff: StaffPrincipal, input: { invoiceId: string; provider: PlatformPaymentProvider; reference: string; note?: string }) {
    return this.claim(staff, { kind: 'saas_invoice', invoiceId: input.invoiceId }, input);
  }

  claimSmsCredits(staff: StaffPrincipal, input: { segments?: number; amountKes?: number; provider: PlatformPaymentProvider; reference: string; note?: string }) {
    return this.claim(staff, { kind: 'sms_credits', segments: input.segments, amountKes: input.amountKes }, input);
  }

  /**
   * "I paid but it isn't showing": for one M-Pesa prompt or Paystack payment that we could not
   * confirm. The code from the receipt goes to NetPort to check; it is never asked for otherwise.
   */
  async claimAttempt(staff: StaffPrincipal, paymentId: string, input: { reference: string; note?: string }) {
    const reference = input.reference.trim().toUpperCase();
    return this.db.asSystem(async (tx) => {
      const [p] = await tx
        .select()
        .from(platformPayments)
        .where(and(eq(platformPayments.id, paymentId), eq(platformPayments.tenantId, staff.tenantId)))
        .for('update');
      if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (p.status === 'success') throw conflict('ALREADY_PAID', 'This payment is already on your account');
      if (p.status === 'pending_approval') throw conflict('ALREADY_CLAIMED', 'NetPort is already checking this payment');
      if (!['processing', 'failed'].includes(p.status) || (p.method !== 'stk' && p.method !== 'checkout')) {
        throw conflict('NOT_CLAIMABLE', 'This payment cannot be checked this way');
      }
      if (p.invoiceId) {
        const [inv] = await tx.select({ status: platformInvoices.status }).from(platformInvoices).where(eq(platformInvoices.id, p.invoiceId));
        if (inv?.status === 'paid') throw conflict('ALREADY_PAID', 'This invoice is already paid');
      }
      await this.assertReferenceUnused(tx, p.provider, reference);
      const [updated] = await tx
        .update(platformPayments)
        .set({
          status: 'pending_approval',
          providerReceipt: reference,
          note: input.note?.slice(0, 500) ?? p.note,
          raw: { ...(p.raw ?? {}), claimedAfter: p.status, claimedAt: new Date().toISOString() },
        })
        .where(eq(platformPayments.id, p.id))
        .returning();
      return toDto(updated);
    });
  }

  /**
   * One payment, for the page that waits on it. A prompt that M-Pesa never called back about is
   * asked about directly after a short wait, so a lost callback does not leave the ISP stuck.
   */
  async getForTenant(staff: StaffPrincipal, paymentId: string) {
    const [p] = await this.db.asSystem((tx) =>
      tx.select().from(platformPayments).where(and(eq(platformPayments.id, paymentId), eq(platformPayments.tenantId, staff.tenantId))).limit(1),
    );
    if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
    if (p.status === 'processing' && p.method === 'stk' && p.checkoutRequestId && Date.now() - p.createdAt.getTime() > STK_QUERY_AFTER_MS) {
      await this.queryStk(p);
    } else if (p.status === 'processing' && p.method === 'checkout') {
      await this.reconcileCheckout(p).catch((err: Error) => this.logger.warn({ paymentId: p.id, err: err.message }, 'Paystack check failed'));
    }
    const [fresh] = await this.db.asSystem((tx) => tx.select().from(platformPayments).where(eq(platformPayments.id, p.id)).limit(1));
    return toDto(fresh);
  }

  private async queryStk(p: PaymentRow) {
    try {
      const resolved = await this.receiving.resolveCredentials();
      const r = await this.daraja.stkQuery(resolved.creds, resolved.businessShortCode, p.checkoutRequestId!);
      if (r.resultCode === null) return;
      if (r.resultCode === '0') {
        await this.settlePayment(p.id, { methodHint: 'stk' });
        return;
      }
      await this.db.asSystem((tx) =>
        tx
          .update(platformPayments)
          .set({ status: 'failed', raw: { ...(p.raw ?? {}), stkResultCode: r.resultCode, stkResultDesc: r.resultDesc } })
          .where(and(eq(platformPayments.id, p.id), eq(platformPayments.status, 'processing'))),
      );
    } catch (err) {
      this.logger.warn({ paymentId: p.id, err: (err as Error).message }, 'STK status check failed');
    }
  }

  private async assertReferenceUnused(tx: Tx, provider: PlatformPaymentProvider, reference: string) {
    const [dup] = await tx
      .select({ id: platformPayments.id })
      .from(platformPayments)
      .where(and(eq(platformPayments.provider, provider), eq(platformPayments.providerReceipt, reference)))
      .limit(1);
    if (dup) throw conflict('REFERENCE_ALREADY_USED', 'This transaction reference was already submitted');
  }

  async stk(staff: StaffPrincipal, f: PayFor, phone: string) {
    const q = await this.quote(staff.tenantId, f);
    return this.pushStk(staff, { ...q, phone });
  }

  stkPayInvoice(staff: StaffPrincipal, input: { invoiceId: string; phone: string }) {
    return this.stk(staff, { kind: 'saas_invoice', invoiceId: input.invoiceId }, input.phone);
  }

  stkPrepay(staff: StaffPrincipal, input: { months: PrepayMonths; phone: string }) {
    return this.stk(staff, { kind: 'prepay', months: input.months }, input.phone);
  }

  claimPrepay(staff: StaffPrincipal, input: { months: PrepayMonths; provider: PlatformPaymentProvider; reference: string; note?: string }) {
    return this.claim(staff, { kind: 'prepay', months: input.months }, input);
  }

  stkBuyAi(staff: StaffPrincipal, input: { amountKes: number; phone: string }) {
    return this.stk(staff, { kind: 'ai_credits', amountKes: input.amountKes }, input.phone);
  }

  claimAiCredits(staff: StaffPrincipal, input: { amountKes: number; provider: PlatformPaymentProvider; reference: string; note?: string }) {
    return this.claim(staff, { kind: 'ai_credits', amountKes: input.amountKes }, input);
  }

  stkBuySms(staff: StaffPrincipal, input: { segments?: number; amountKes?: number; phone: string }) {
    return this.stk(staff, { kind: 'sms_credits', segments: input.segments, amountKes: input.amountKes }, input.phone);
  }

  private async pushStk(staff: StaffPrincipal, input: Quote & { phone: string }) {
    const [{ n }] = await this.db.asSystem((tx) =>
      tx
        .select({ n: sql<number>`count(*)::int` })
        .from(platformPayments)
        .where(and(eq(platformPayments.phone, input.phone), eq(platformPayments.method, 'stk'), ne(platformPayments.status, 'success'), gt(platformPayments.createdAt, sql`now() - interval '10 minutes'`))),
    );
    if (n >= 5) throw tooMany('This phone has had several payment prompts already. Wait a few minutes, then try again.', 600);
    const resolved = await this.receiving.resolveCredentials();
    const [p] = await this.db.asSystem((tx) =>
      tx
        .insert(platformPayments)
        .values({
          tenantId: staff.tenantId,
          kind: input.kind,
          invoiceId: input.invoiceId,
          status: 'processing',
          method: 'stk',
          provider: 'mpesa',
          amountKes: input.amountKes,
          segments: input.segments,
          phone: input.phone,
          submittedByStaffId: staff.id,
          raw: rawOf(input),
        })
        .returning(),
    );

    try {
      const res = await this.daraja.stkPush(resolved.creds, {
        businessShortCode: resolved.businessShortCode,
        partyB: resolved.partyB,
        transactionType: resolved.transactionType,
        amount: input.amountKes,
        phone: input.phone,
        accountReference: clampReference(input.accountRef),
        description: clampDescription(input.description),
        callbackUrl: resolved.callbackUrl,
      });
      const [updated] = await this.db.asSystem((tx) =>
        tx
          .update(platformPayments)
          .set({
            checkoutRequestId: res.checkoutRequestId,
            merchantRequestId: res.merchantRequestId,
            raw: { ...(p.raw ?? {}), customerMessage: res.customerMessage },
          })
          .where(eq(platformPayments.id, p.id))
          .returning(),
      );
      return {
        ...toDto(updated),
        customerMessage: res.customerMessage,
      };
    } catch (err) {
      await this.db.asSystem((tx) =>
        tx
          .update(platformPayments)
          .set({
            status: 'failed',
            raw: { error: err instanceof Error ? err.message : 'STK failed' },
          })
          .where(eq(platformPayments.id, p.id)),
      );
      this.logger.warn({ err, paymentId: p.id }, 'Platform STK push failed');
      throw badRequest('STK_FAILED', err instanceof Error ? err.message : 'STK push failed');
    }
  }

  async approve(owner: PlatformOwnerPrincipal, paymentId: string, note?: string) {
    const outcome = await this.settlePayment(paymentId, {
      approvedById: owner.id,
      methodHint: 'manual',
      note,
    });
    await this.audit.record({
      action: 'saas.payment_approved',
      targetType: 'platform_payment',
      targetId: paymentId,
      tenantId: outcome.tenantId,
      scope: 'platform',
      metadata: { kind: outcome.kind },
    });
    return outcome.dto;
  }

  async reject(owner: PlatformOwnerPrincipal, paymentId: string, reason: string) {
    const [existing] = await this.db.asSystem((tx) =>
      tx.select().from(platformPayments).where(eq(platformPayments.id, paymentId)).limit(1),
    );
    if (!existing || !['pending_approval', 'processing'].includes(existing.status)) {
      throw conflict('PAYMENT_NOT_REJECTABLE', 'Payment not found or already settled');
    }
    const [p] = await this.db.asSystem((tx) =>
      tx
        .update(platformPayments)
        .set({
          status: 'rejected',
          approvedByPlatformUserId: owner.id,
          note: reason.slice(0, 500),
          raw: { ...(existing.raw ?? {}), rejectReason: reason },
        })
        .where(eq(platformPayments.id, paymentId))
        .returning(),
    );
    return toDto(p);
  }

  /** Mark SaaS invoice paid (platform console) and activate subscription. */
  async markInvoicePaid(invoiceId: string, method: 'mpesa' | 'bank' | 'manual' | 'card' | 'wire', reference: string) {
    const [inv] = await this.db.asSystem(async (tx) => {
      const [row] = await tx
        .update(platformInvoices)
        .set({ status: 'paid', paidAt: new Date(), method, reference })
        .where(and(eq(platformInvoices.id, invoiceId), inArray(platformInvoices.status, ['open', 'overdue', 'draft'])))
        .returning();
      return row ? [row] : [];
    });
    if (!inv) throw conflict('INVOICE_NOT_PAYABLE', 'Invoice not found or already settled');

    await this.db.asSystem((tx) =>
      tx.insert(platformPayments).values({
        tenantId: inv.tenantId,
        kind: 'saas_invoice',
        invoiceId: inv.id,
        status: 'success',
        method: 'manual',
        provider: method === 'mpesa' ? 'mpesa' : method === 'bank' ? 'bank' : 'manual',
        amountKes: inv.amountKes,
        providerReceipt: reference.trim().toUpperCase(),
        paidAt: new Date(),
        approvedByPlatformUserId: null,
      }),
    );

    await this.lifecycle.activateOnSaasPayment(inv.tenantId);
    const [t] = await this.db.asSystem((tx) => tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, inv.tenantId)));
    return {
      id: inv.id,
      tenantId: inv.tenantId,
      tenantName: t?.name ?? '',
      number: inv.number,
      amountKes: inv.amountKes,
      currency: 'KES' as const,
      status: 'paid' as const,
      billingModel: inv.billingModel ?? undefined,
      billingBasis: inv.billingBasis ?? undefined,
      issuedAt: inv.issuedAt.toISOString(),
      dueAt: inv.dueAt.toISOString(),
      paidAt: new Date().toISOString(),
      method,
      reference,
      notes: inv.notes ?? undefined,
    };
  }

  async handlePlatformStkCallback(token: string, body: StkCallbackBody): Promise<'accepted' | 'rejected' | 'duplicate'> {
    const settings = await this.receiving.findByWebhookToken(token);
    if (!settings) return 'rejected';
    const cb = body?.Body?.stkCallback;
    if (!cb?.CheckoutRequestID) return 'rejected';

    const [p] = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(platformPayments)
        .where(eq(platformPayments.checkoutRequestId, cb.CheckoutRequestID!))
        .for('update'),
    );
    if (!p) return 'rejected';
    if (p.status === 'success') return 'duplicate';

    const code = String(cb.ResultCode ?? '');
    if (code !== '0') {
      await this.db.asSystem((tx) =>
        tx
          .update(platformPayments)
          .set({
            status: code === '1032' ? 'failed' : 'failed',
            raw: { ...(p.raw ?? {}), stkResultCode: code, stkResultDesc: cb.ResultDesc },
          })
          .where(eq(platformPayments.id, p.id)),
      );
      return 'accepted';
    }

    const meta = Object.fromEntries((cb.CallbackMetadata?.Item ?? []).map((i) => [i.Name, i.Value]));
    const receipt = meta.MpesaReceiptNumber ? String(meta.MpesaReceiptNumber).toUpperCase() : null;
    const amount = Math.round(Number(meta.Amount ?? p.amountKes));

    await this.settlePayment(p.id, {
      receipt: receipt ?? undefined,
      amountKes: amount,
      paidAt: parseDarajaTime(meta.TransactionDate),
      phone: meta.PhoneNumber ? String(meta.PhoneNumber) : undefined,
      methodHint: 'stk',
    });
    return 'accepted';
  }

  private async settlePayment(
    paymentId: string,
    opts: {
      approvedById?: string;
      receipt?: string;
      amountKes?: number;
      paidAt?: Date;
      phone?: string;
      note?: string;
      methodHint?: 'manual' | 'stk' | 'claim' | 'checkout';
    },
  ) {
    const p = await this.db.asSystem(async (tx) => {
      const [row] = await tx.select().from(platformPayments).where(eq(platformPayments.id, paymentId)).for('update');
      if (!row) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (row.status === 'success') return { already: true as const, row };
      if (!['pending_approval', 'processing'].includes(row.status)) {
        throw conflict('PAYMENT_NOT_SETTLEABLE', `Payment is ${row.status}`);
      }
      const [updated] = await tx
        .update(platformPayments)
        .set({
          status: 'success',
          paidAt: opts.paidAt ?? new Date(),
          providerReceipt: opts.receipt ?? row.providerReceipt,
          amountKes: opts.amountKes ?? row.amountKes,
          phone: opts.phone ?? row.phone,
          approvedByPlatformUserId: opts.approvedById ?? row.approvedByPlatformUserId,
          note: opts.note ?? row.note,
          raw: { ...(row.raw ?? {}), settledVia: opts.methodHint ?? 'manual' },
        })
        .where(eq(platformPayments.id, paymentId))
        .returning();
      return { already: false as const, row: updated };
    });

    if (!p.already) {
      if (p.row.kind === 'saas_invoice' && p.row.invoiceId) {
        await this.db.asSystem((tx) =>
          tx
            .update(platformInvoices)
            .set({
              status: 'paid',
              paidAt: p.row.paidAt ?? new Date(),
              method: invoiceMethodOf(p.row.provider),
              reference: p.row.providerReceipt ?? p.row.id.slice(0, 12),
            })
            .where(and(eq(platformInvoices.id, p.row.invoiceId!), inArray(platformInvoices.status, ['open', 'overdue', 'draft']))),
        );
        await this.lifecycle.activateOnSaasPayment(p.row.tenantId);
      } else if (p.row.kind === 'plan_start') {
        await this.startPlanFromPayment(p.row);
      } else if (p.row.kind === 'prepay') {
        await this.recordPrepay(p.row);
      } else if (p.row.kind === 'ai_credits' && p.row.segments) {
        await this.aiCredits.adjust(p.row.tenantId, p.row.segments, 'topup', null, `Bought for KES ${p.row.amountKes} (payment ${p.row.id.slice(0, 8)})`);
      } else if (p.row.kind === 'sms_credits' && p.row.segments) {
        await this.credits.credit(p.row.tenantId, p.row.segments, {
          reason: 'mpesa_topup',
          kesAmount: p.row.amountKes,
          note: p.row.note ?? 'SMS credit purchase',
          relatedType: 'platform_payment',
          relatedId: p.row.id,
          createdById: opts.approvedById,
        });
      }
    }

    const [t] = await this.db.asSystem((tx) =>
      tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, p.row.tenantId)),
    );
    return { tenantId: p.row.tenantId, kind: p.row.kind, dto: toDto(p.row, t?.name) };
  }

  /** A paid first month: keep the receipt as a paid invoice, then switch the plan on. */
  /** Months paid ahead become credit (more than was paid), taken off each monthly bill. */
  private async recordPrepay(p: PaymentRow) {
    const months = Number((p.raw as { months?: number } | null)?.months ?? 0);
    const planTier = ((p.raw as { planTier?: TenantPlanTier } | null)?.planTier ?? 'starter') as TenantPlanTier;
    const [plan] = await this.db.asSystem((tx) => tx.select({ name: platformPlans.name }).from(platformPlans).where(eq(platformPlans.id, planTier)).limit(1));
    const inv = await this.invoicing.recordAdvance({
      tenantId: p.tenantId,
      amountKes: p.amountKes,
      planTier,
      planName: plan?.name ?? planTier,
      method: invoiceMethodOf(p.provider),
      reference: p.providerReceipt ?? p.id.slice(0, 12),
      paidAt: p.paidAt ?? new Date(),
      prepay: { months, creditKes: p.segments ?? p.amountKes },
    });
    await this.db.asSystem((tx) => tx.update(platformPayments).set({ invoiceId: inv.id }).where(eq(platformPayments.id, p.id)));
    await this.lifecycle.activateOnSaasPayment(p.tenantId);
  }

  private async startPlanFromPayment(p: PaymentRow) {
    const planTier = (p.raw as { planTier?: TenantPlanTier } | null)?.planTier;
    if (!planTier) {
      this.logger.error({ paymentId: p.id }, 'Plan payment without a plan; needs a person');
      return;
    }
    const [plan] = await this.db.asSystem((tx) => tx.select({ name: platformPlans.name }).from(platformPlans).where(eq(platformPlans.id, planTier)).limit(1));
    const inv = await this.invoicing.recordAdvance({
      tenantId: p.tenantId,
      amountKes: p.amountKes,
      planTier,
      planName: plan?.name ?? planTier,
      method: invoiceMethodOf(p.provider),
      reference: p.providerReceipt ?? p.id.slice(0, 12),
      paidAt: p.paidAt ?? new Date(),
    });
    await this.db.asSystem((tx) => tx.update(platformPayments).set({ invoiceId: inv.id }).where(eq(platformPayments.id, p.id)));
    await this.lifecycle.startPlan(p.tenantId, planTier);
  }
}
