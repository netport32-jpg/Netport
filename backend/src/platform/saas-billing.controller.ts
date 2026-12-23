import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { listOf } from '../common/pagination';
import { zBody, zPhone } from '../common/zod.pipe';
import { and, asc, count, desc, eq, isNotNull, ne } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import {
  assistantBalances,
  assistantSettings,
  platformInvoices,
  platformPayments,
  platformPlans,
  tenantSettings,
  tenantSmsGateways,
  tenants,
  type TenantPlanTier,
} from '../database/schema';
import { MessagingCreditsService } from '../messaging/messaging-credits.service';
import { badRequest, notFound } from '../common/errors';
import { PlatformReceivingService } from './platform-receiving.service';
import { PlatformPaymentsService } from './platform-payments.service';
import { PlatformLifecycleService } from './platform-lifecycle.service';
import { SaasInvoicingService, PREPAY_OPTIONS, prepayQuote, type PrepayMonths } from './saas-invoicing.service';
import { computePlatformFeeKes, currentNairobiMonthStart, resolveTenantBilling, toPlatformPlanDto } from './saas-billing.rules';
import { CHECKOUT_REFERENCE, MIN_AI_TOPUP_KES, MIN_SMS_TOPUP_KES } from './platform-payments.service';

const tier = z.enum(['starter', 'growth', 'scale', 'enterprise']);
const claimProvider = z.enum(['mpesa', 'bank']);
/** SMS credits by how many messages, or by how much money (what most ISPs think in). */
const smsAmount = z
  .object({
    segments: z.coerce.number().int().min(1).max(1_000_000).optional(),
    amountKes: z.coerce.number().int().min(MIN_SMS_TOPUP_KES).max(1_000_000).optional(),
  })
  .strict();
const prepayMonths = z.object({ months: z.union([z.literal(3), z.literal(6), z.literal(12)]) });
const aiAmount = z.object({ amountKes: z.coerce.number().int().min(MIN_AI_TOPUP_KES).max(1_000_000) });
const oneAmount = (v: { segments?: number; amountKes?: number }) => (v.segments === undefined) !== (v.amountKes === undefined);
const smsBody = smsAmount.refine(oneAmount, { message: 'Give either segments or amountKes' });
const claimFields = { provider: claimProvider, reference: z.string().trim().min(2).max(60), note: z.string().trim().max(500).optional() };
type SmsAmount = { segments?: number; amountKes?: number };
type Claim = { provider: 'mpesa' | 'bank'; reference: string; note?: string };

/**
 * ISP admin SaaS billing — reachable while tenant is suspended (see AuthGuard allowlist).
 * Subscriber M-Pesa never flows here; payments go to the platform owner's Till/bank.
 */
@Principals('staff')
@Controller('saas-billing')
export class SaasBillingController {
  constructor(
    private readonly db: DatabaseService,
    private readonly receivingSvc: PlatformReceivingService,
    private readonly payments: PlatformPaymentsService,
    private readonly lifecycle: PlatformLifecycleService,
    private readonly credits: MessagingCreditsService,
    private readonly invoicing: SaasInvoicingService,
  ) {}

  @RequirePermissions('billing.manage')
  @Get()
  async summary(@CurrentStaff() s: StaffPrincipal) {
    const [t] = await this.db.asSystem((tx) => tx.select().from(tenants).where(eq(tenants.id, s.tenantId)).limit(1));
    if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    const [plan] = await this.db.asSystem((tx) =>
      tx.select().from(platformPlans).where(eq(platformPlans.id, t.planTier)).limit(1),
    );
    const billing = resolveTenantBilling(t, plan);
    // This month so far, by the same rules as the invoice on the 1st.
    const monthStart = currentNairobiMonthStart();
    const used = await this.db.asSystem((tx) => this.invoicing.basis(tx, s.tenantId, monthStart, new Date()));
    const estimatedNextKes = computePlatformFeeKes({ ...billing, ...used });

    const invoices = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(platformInvoices)
        .where(and(eq(platformInvoices.tenantId, s.tenantId), ne(platformInvoices.status, 'draft')))
        .orderBy(desc(platformInvoices.issuedAt))
        .limit(24),
    );
    const open = invoices.find((i) => i.status === 'open' || i.status === 'overdue');
    const balance = await this.credits.getBalance(s.tenantId);
    // ISPs with their own SMS gateway only use NetPort credits as a fallback, if at all.
    const smsRoute = await this.db.withTenant(s.tenantId, async (tx) => ({
      own: (
        await tx
          .select({ n: count() })
          .from(tenantSmsGateways)
          .where(and(eq(tenantSmsGateways.tenantId, s.tenantId), eq(tenantSmsGateways.isActive, true), isNotNull(tenantSmsGateways.verifiedAt)))
      )[0].n,
      fallback: (await tx.select({ f: tenantSettings.smsPlatformFallback }).from(tenantSettings).where(eq(tenantSettings.tenantId, s.tenantId)))[0]?.f ?? true,
    }));
    const sms = { ...balance, ownGateways: Number(smsRoute.own), platformFallback: smsRoute.fallback, minTopUpKes: MIN_SMS_TOPUP_KES };
    // Assistant credit, so whoever pays NetPort sees it next to SMS credit (1 credit = KES 0.01).
    const ai = await this.db.withTenant(s.tenantId, async (tx) => {
      const [b] = await tx.select({ c: assistantBalances.balanceCredits }).from(assistantBalances).where(eq(assistantBalances.tenantId, s.tenantId));
      const [st] = await tx.select({ m: assistantSettings.keyMode }).from(assistantSettings).where(eq(assistantSettings.tenantId, s.tenantId));
      return { balanceKes: (b?.c ?? 0) / 100, keyMode: st?.m ?? 'managed', minTopUpKes: MIN_AI_TOPUP_KES };
    });
    const receiving = await this.receivingSvc.getPublic(t.slug);
    const creditKes = await this.db.asSystem((tx) => this.invoicing.creditKes(tx, s.tenantId));
    const [planStarted] = await this.db.asSystem((tx) =>
      tx
        .select({ id: platformPayments.id })
        .from(platformPayments)
        .where(and(eq(platformPayments.tenantId, s.tenantId), eq(platformPayments.kind, 'plan_start'), eq(platformPayments.status, 'success')))
        .limit(1),
    );
    const plans = await this.db.asSystem((tx) =>
      tx.select().from(platformPlans).where(eq(platformPlans.isActive, true)).orderBy(asc(platformPlans.sortOrder)),
    );

    return {
      tenant: {
        id: t.id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        planTier: t.planTier,
        pendingPlanTier: t.pendingPlanTier,
        billingPeriodEnd: t.billingPeriodEnd?.toISOString() ?? null,
        trialEndsAt: t.trialEndsAt?.toISOString() ?? null,
        suspendedAt: t.suspendedAt?.toISOString() ?? null,
        scheduledPurgeAt: t.scheduledPurgeAt?.toISOString() ?? null,
        suspendedReason: t.suspendedReason,
        billingModel: billing.model,
        billingRateKes: billing.rateKes,
        billingPercentBps: billing.percentBps,
        billingMinimumKes: billing.minimumKes,
        billingVolume: billing.volume,
        activeSubscribers: used.activeSubscribers,
        homeSubscribers: used.homeSubscribers,
        hotspotKes: used.hotspotKes,
        estimatedNextKes,
        /** A private deal, shown so both sides see the same terms. */
        customPlanName: t.customPlanName,
        customTerms: t.customTerms,
        customPriceUntil: billing.overrideActive ? (t.billingOverrideUntil?.toISOString() ?? null) : null,
        customPriceActive: billing.overrideActive,
      },
      prepay: t.status === 'trial' ? null : await this.db.asSystem(async (tx) => {
        const base = await this.invoicing.prepayBaseKes(tx, t);
        return base < 1 ? null : { baseMonthlyKes: base, options: PREPAY_OPTIONS.map((o) => prepayQuote(base, o.months)) };
      }),
      plan: plan ? toPlatformPlanDto(plan) : null,
      plans: plans.map(toPlatformPlanDto),
      openInvoice: open
        ? {
            id: open.id,
            number: open.number,
            amountKes: open.amountKes,
            status: open.status,
            dueAt: open.dueAt.toISOString(),
            issuedAt: open.issuedAt.toISOString(),
            billingModel: open.billingModel,
            billingBasis: open.billingBasis,
          }
        : null,
      invoices: invoices.map((i) => ({
        id: i.id,
        number: i.number,
        amountKes: i.amountKes,
        status: i.status,
        dueAt: i.dueAt.toISOString(),
        issuedAt: i.issuedAt.toISOString(),
        paidAt: i.paidAt?.toISOString() ?? null,
        method: i.method,
        reference: i.reference,
        notes: i.notes,
        /** "advance" = a first month paid when starting a plan. */
        kind: (i.billingBasis as { kind?: string } | null)?.kind === 'advance' ? ('advance' as const) : ('monthly' as const),
        creditAppliedKes: Number((i.billingBasis as { creditAppliedKes?: number } | null)?.creditAppliedKes ?? 0),
      })),
      sms,
      ai,
      receiving,
      creditKes,
      /** On the free trial and no plan paid yet: show "choose a plan and pay". */
      canStartPlan: t.status === 'trial' && !planStarted,
      locked: t.status === 'suspended' || t.status === 'purge_scheduled',
    };
  }

  @RequirePermissions('billing.manage')
  @Get('receiving')
  getReceivingInstructions(@CurrentStaff() s: StaffPrincipal) {
    return this.db.asSystem(async (tx) => {
      const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, s.tenantId)).limit(1);
      return this.receivingSvc.getPublic(t?.slug);
    });
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.plan_change', 'tenant')
  @Post('plan')
  async changePlan(
    @CurrentStaff() s: StaffPrincipal,
    @Body(zBody(z.object({ planTier: tier }).strict())) b: { planTier: TenantPlanTier },
  ) {
    const [t] = await this.db.asSystem((tx) => tx.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, s.tenantId)));
    if (t && (t.status === 'suspended' || t.status === 'purge_scheduled')) {
      throw badRequest('TENANT_LOCKED', 'Pay outstanding invoices before changing plan');
    }
    const result = await this.lifecycle.changePlan(s.tenantId, b.planTier);
    if (!result.applied) throw badRequest('PLAN_CHANGE_FAILED', result.reason === 'plan_inactive' ? 'Plan is not available' : 'Tenant not found');
    return this.summary(s);
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.invoice_claim', 'platform_payment')
  @Post('invoices/:id/claim')
  claimInvoice(
    @CurrentStaff() s: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object(claimFields).strict())) b: Claim,
  ) {
    return this.payments.claimInvoice(s, { invoiceId: id, ...b });
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.invoice_stk', 'platform_payment')
  @Post('invoices/:id/stk')
  stkInvoice(
    @CurrentStaff() s: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ phone: zPhone }).strict())) b: { phone: string },
  ) {
    return this.payments.stkPayInvoice(s, { invoiceId: id, phone: b.phone });
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.sms_claim', 'platform_payment')
  @Post('sms-credits/claim')
  claimSms(
    @CurrentStaff() s: StaffPrincipal,
    @Body(zBody(smsAmount.extend(claimFields).strict().refine(oneAmount, { message: 'Give either segments or amountKes' }))) b: SmsAmount & Claim,
  ) {
    return this.payments.claimSmsCredits(s, b);
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.sms_stk', 'platform_payment')
  @Post('sms-credits/stk')
  stkSms(
    @CurrentStaff() s: StaffPrincipal,
    @Body(zBody(smsAmount.extend({ phone: zPhone }).strict().refine(oneAmount, { message: 'Give either segments or amountKes' }))) b: SmsAmount & { phone: string },
  ) {
    return this.payments.stkBuySms(s, b);
  }

  // ---- Paying several months ahead, at a discount: the credit comes off each monthly bill ----

  @RequirePermissions('billing.manage')
  @Audit('saas.prepay_stk', 'platform_payment')
  @Post('prepay/stk')
  stkPrepay(@CurrentStaff() s: StaffPrincipal, @Body(zBody(prepayMonths.extend({ phone: zPhone }).strict())) b: { months: PrepayMonths; phone: string }) {
    return this.payments.stkPrepay(s, b);
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.prepay_checkout', 'platform_payment')
  @Post('prepay/checkout')
  checkoutPrepay(@CurrentStaff() s: StaffPrincipal, @Body(zBody(prepayMonths.strict())) b: { months: PrepayMonths }) {
    return this.payments.startCheckout(s, { kind: 'prepay', months: b.months });
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.prepay_claim', 'platform_payment')
  @Post('prepay/claim')
  claimPrepay(@CurrentStaff() s: StaffPrincipal, @Body(zBody(prepayMonths.extend(claimFields).strict())) b: { months: PrepayMonths } & Claim) {
    return this.payments.claimPrepay(s, b);
  }

  // ---- Assistant (AI) credits: pay NetPort, credits land automatically once the payment is confirmed ----

  @RequirePermissions('billing.manage')
  @Get('ai-credits/quote')
  quoteAi(@Query(zBody(aiAmount)) q: { amountKes: number }) {
    return this.payments.quote('', { kind: 'ai_credits', amountKes: q.amountKes }).then((r) => ({ amountKes: r.amountKes, credits: r.segments ?? 0, worthKes: (r.segments ?? 0) / 100 }));
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.ai_stk', 'platform_payment')
  @Post('ai-credits/stk')
  stkAi(@CurrentStaff() s: StaffPrincipal, @Body(zBody(aiAmount.extend({ phone: zPhone }).strict())) b: { amountKes: number; phone: string }) {
    return this.payments.stkBuyAi(s, b);
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.ai_checkout', 'platform_payment')
  @Post('ai-credits/checkout')
  checkoutAi(@CurrentStaff() s: StaffPrincipal, @Body(zBody(aiAmount.strict())) b: { amountKes: number }) {
    return this.payments.startCheckout(s, { kind: 'ai_credits', amountKes: b.amountKes });
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.ai_claim', 'platform_payment')
  @Post('ai-credits/claim')
  claimAi(@CurrentStaff() s: StaffPrincipal, @Body(zBody(aiAmount.extend(claimFields).strict())) b: { amountKes: number } & Claim) {
    return this.payments.claimAiCredits(s, b);
  }

  /** Card / M-Pesa / bank on Paystack's page for an invoice. Returns the page to open. */
  @RequirePermissions('billing.manage')
  @Audit('saas.invoice_checkout', 'platform_payment')
  @Post('invoices/:id/checkout')
  checkoutInvoice(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.startCheckout(s, { kind: 'saas_invoice', invoiceId: id });
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.sms_checkout', 'platform_payment')
  @Post('sms-credits/checkout')
  checkoutSms(
    @CurrentStaff() s: StaffPrincipal,
    @Body(zBody(smsBody)) b: SmsAmount,
  ) {
    return this.payments.startCheckout(s, { kind: 'sms_credits', ...b });
  }

  // ---- Starting a plan from the free trial: choose it and pay the first month now ----

  /** How much the first month is, before choosing how to pay. */
  @RequirePermissions('billing.manage')
  @Get('plan/:tier/quote')
  quotePlan(@CurrentStaff() s: StaffPrincipal, @Param('tier') raw: string) {
    return this.payments.planAdvance(s.tenantId, parseTier(raw));
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.plan_checkout', 'platform_payment')
  @Post('plan/:tier/checkout')
  checkoutPlan(@CurrentStaff() s: StaffPrincipal, @Param('tier') raw: string) {
    return this.payments.startCheckout(s, { kind: 'plan_start', planTier: parseTier(raw) });
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.plan_stk', 'platform_payment')
  @Post('plan/:tier/stk')
  stkPlan(@CurrentStaff() s: StaffPrincipal, @Param('tier') raw: string, @Body(zBody(z.object({ phone: zPhone }).strict())) b: { phone: string }) {
    return this.payments.stk(s, { kind: 'plan_start', planTier: parseTier(raw) }, b.phone);
  }

  @RequirePermissions('billing.manage')
  @Audit('saas.plan_claim', 'platform_payment')
  @Post('plan/:tier/claim')
  claimPlan(@CurrentStaff() s: StaffPrincipal, @Param('tier') raw: string, @Body(zBody(z.object(claimFields).strict())) b: Claim) {
    return this.payments.claim(s, { kind: 'plan_start', planTier: parseTier(raw) }, b);
  }

  // ---- Following one payment ----

  /** For the page waiting on an M-Pesa prompt or Paystack: checks with them when it is overdue. */
  @RequirePermissions('billing.manage')
  @Get('payments/:id')
  payment(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.getForTenant(s, id);
  }

  /** "I paid but it isn't showing": the receipt code for one payment we could not confirm. */
  @RequirePermissions('billing.manage')
  @Audit('saas.payment_claim', 'platform_payment')
  @Post('payments/:id/claim')
  claimPayment(
    @CurrentStaff() s: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ reference: claimFields.reference, note: claimFields.note }).strict())) b: { reference: string; note?: string },
  ) {
    return this.payments.claimAttempt(s, id, b);
  }

  /** After Paystack sends the ISP back: confirms with Paystack (never trusts the address). */
  @RequirePermissions('billing.manage')
  @Post('checkout/:reference/confirm')
  confirmCheckout(@CurrentStaff() s: StaffPrincipal, @Param('reference') reference: string) {
    if (!CHECKOUT_REFERENCE.test(reference)) throw badRequest('INVALID_REFERENCE', 'Unknown payment reference');
    return this.payments.confirmCheckout(s, reference);
  }

  @RequirePermissions('billing.manage')
  @Get('payments')
  async myPayments(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.payments.listForTenant(s.tenantId));
  }

  @RequirePermissions('billing.manage')
  @Post('sms-credits/estimate')
  async estimateSms(
    @CurrentStaff() s: StaffPrincipal,
    @Body(zBody(smsBody)) b: SmsAmount,
  ) {
    const bal = await this.credits.getBalance(s.tenantId);
    const q = await this.payments.quote(s.tenantId, { kind: 'sms_credits', ...b });
    return {
      segments: q.segments ?? 0,
      priceKesPerSegment: bal.priceKesPerSegment,
      estimatedKes: q.amountKes,
      balanceSegments: bal.balanceSegments,
    };
  }
}

function parseTier(raw: string): TenantPlanTier {
  const r = tier.safeParse(raw);
  if (!r.success) throw badRequest('PLAN_UNAVAILABLE', 'That plan is not available');
  return r.data;
}
