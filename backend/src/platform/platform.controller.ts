import type { Response } from 'express';
import { PlatformInsightsService } from './platform-insights.service';
import { DataExportService } from '../workspace/data-export.service';
import type { PlatformRole } from '../database/schema';
import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentOwner, Principals, PlatformRoles, RequireStepUp } from '../common/decorators';
import type { PlatformOwnerPrincipal } from '../common/principal';
import { badRequest } from '../common/errors';
import { listOf } from '../common/pagination';
import { zBody, zEmail, zKes, zPhone, zSlug } from '../common/zod.pipe';
import { FEATURE_KEYS, LIMIT_KEYS } from '../entitlements/entitlements';
import { DemoIspsService } from './demo-isps.service';
import { ProblemsService } from './problems.service';
import { PlatformService } from './platform.service';
import { SaasInvoicingService } from './saas-invoicing.service';
import { SaasOpsService } from './saas-ops.service';
import { PlatformReceivingService } from './platform-receiving.service';
import { PlatformPaymentsService } from './platform-payments.service';
import { PlatformLifecycleService } from './platform-lifecycle.service';

const tier = z.enum(['starter', 'growth', 'scale', 'enterprise']);
const billingModel = z.enum(['active_plus_hotspot', 'flat_monthly', 'per_active_subscriber', 'percent_of_collections']);
const tenantStatus = z.enum(['trial', 'active', 'past_due', 'suspended', 'purge_scheduled', 'cancelled']);
const limit = z.number().int().min(1).max(10_000_000).nullable();
const overridesSchema = z
  .object({
    limits: z.partialRecord(z.enum(LIMIT_KEYS), z.number().int().min(0).max(10_000_000).nullable()).optional(),
    features: z.partialRecord(z.enum(FEATURE_KEYS), z.boolean()).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();
const updatePlanSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    pricePerMonth: zKes,
    billingModel,
    percentBps: z.coerce.number().int().min(0).max(10_000),
    minimumKes: zKes,
    volumeFrom: z.number().int().min(1).max(10_000_000).nullable(),
    volumeRateKes: z.number().int().min(0).max(10_000).nullable(),
    customerCap: z.coerce.number().int().min(1).max(10_000_000),
    routerLimit: limit,
    staffLimit: limit,
    siteLimit: limit,
    featureKeys: z.array(z.enum(FEATURE_KEYS)).max(FEATURE_KEYS.length),
    includedSmsSegments: z.coerce.number().int().min(0).max(10_000_000),
    features: z.array(z.string().trim().min(1).max(120)).max(40),
    deployment: z.enum(['shared', 'hybrid', 'dedicated']),
    isActive: z.boolean(),
  })
  .partial()
  .strict();
const receivingSchema = z
  .object({
    mpesaEnabled: z.boolean(),
    mpesaInstrument: z.enum(['paybill', 'till']),
    mpesaShortcode: z.string().trim().max(20).nullable(),
    mpesaTillNumber: z.string().trim().max(20).nullable(),
    mpesaAccountLabel: z.string().trim().max(80).nullable(),
    collectionMode: z.enum(['instructions_only', 'stk_live']),
    credentialMode: z.enum(['platform_app', 'own_app']),
    environment: z.enum(['sandbox', 'production']),
    consumerKey: z.string().trim().min(8).max(200).nullable(),
    consumerSecret: z.string().trim().min(8).max(200).nullable(),
    passkey: z.string().trim().min(8).max(200).nullable(),
    clearConsumerKey: z.boolean(),
    clearConsumerSecret: z.boolean(),
    clearPasskey: z.boolean(),
    bankEnabled: z.boolean(),
    bankName: z.string().trim().max(80).nullable(),
    bankAccountName: z.string().trim().max(120).nullable(),
    bankAccountNumber: z.string().trim().max(40).nullable(),
    bankBranch: z.string().trim().max(80).nullable(),
    instructionsNote: z.string().trim().max(1000).nullable(),
    defaultSmsKesPerSegment: z.coerce.number().int().min(0).max(100),
    suspendAfterDays: z.coerce.number().int().min(0).max(90),
    suspensionGraceDays: z.union([z.literal(7), z.literal(14), z.literal(30)]),
    rotateWebhookToken: z.boolean(),
    invoiceReview: z.boolean(),
    paystackEnabled: z.boolean(),
    paystackSecretKey: z.string().trim().max(200).nullable(),
    clearPaystackSecret: z.boolean(),
  })
  .partial()
  .strict();
const platformRole = z.enum(['owner', 'finance', 'support', 'viewer']);

const billingOverrideSchema = z
  .object({
    billingModel: billingModel.nullable(),
    rateKes: zKes.nullable(),
    percentBps: z.coerce.number().int().min(0).max(10_000).nullable(),
    /** The custom price ends at this instant (ISO date); null = no end date. */
    until: z.iso.datetime({ offset: true }).nullable().optional(),
    /** A private plan name the ISP sees, and the deal in plain words. */
    customPlanName: z.string().trim().max(60).nullable().optional(),
    customTerms: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

const createTenantSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    slug: zSlug,
    ownerName: z.string().trim().min(2).max(120),
    ownerEmail: zEmail,
    ownerPhone: zPhone,
    country: z.string().trim().length(2).toUpperCase().default('KE'),
    planTier: tier.default('starter'),
  })
  .strict();
const updateTenantSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    ownerName: z.string().trim().min(2).max(120),
    ownerEmail: zEmail,
    ownerPhone: zPhone,
    country: z.string().trim().length(2).toUpperCase(),
    notes: z.string().trim().max(2000).nullable(),
  })
  .partial()
  .strict();
const listTenantsSchema = z
  .object({ status: tenantStatus.optional(), search: z.string().trim().max(80).optional(), includeDeleted: z.coerce.boolean().optional() })
  .strict();
const invoiceListSchema = z.object({ tenantId: z.uuid().optional(), status: z.enum(['draft', 'open', 'paid', 'overdue', 'void']).optional() }).strict();
const createInvoiceSchema = z
  .object({ tenantId: z.uuid(), amountKes: zKes.optional(), dueInDays: z.coerce.number().int().min(0).max(90).optional(), notes: z.string().trim().max(500).optional() })
  .strict();
const demoSchema = z.object({ reason: z.string().trim().min(5, 'Say why in a few words').max(300), smsNumbers: z.array(zPhone).max(20).default([]) }).strict();
const markPaidSchema = z.object({ method: z.enum(['mpesa', 'bank', 'manual', 'card', 'wire']), reference: z.string().trim().min(2).max(60) }).strict();
const dunningSchema = z
  .object({
    id: z.uuid().optional(),
    name: z.string().trim().min(2).max(60),
    daysOverdue: z.coerce.number().int().min(0).max(365),
    channel: z.enum(['email', 'sms', 'in_app']),
    action: z.enum(['remind', 'warn', 'suspend']),
    enabled: z.boolean(),
  })
  .strict();

/** Shillings with at most two decimals, for message balances. */
const zMoney = z.coerce.number().min(0.01).max(10_000_000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most two decimals');

@Principals('platform_owner')
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly platform: PlatformService,
    private readonly receiving: PlatformReceivingService,
    private readonly payments: PlatformPaymentsService,
    private readonly lifecycle: PlatformLifecycleService,
    private readonly invoicing: SaasInvoicingService,
    private readonly ops: SaasOpsService,
    private readonly insights: PlatformInsightsService,
    private readonly exporter: DataExportService,
    private readonly demos: DemoIspsService,
    private readonly problems: ProblemsService,
  ) {}

  // ---------- owner insights: money, one ISP's problems, a full export ----------

  @Get('money')
  money() {
    return this.insights.money();
  }

  /** What is wrong there right now, worst first. */
  @Get('tenants/:id/problems')
  ispProblems(@Param('id', ParseUUIDPipe) id: string) {
    return this.problems.list(id);
  }

  @Get('tenants/:id/diagnostics')
  diagnostics(@Param('id', ParseUUIDPipe) id: string, @Query(zBody(z.object({ days: z.coerce.number().int().min(1).max(30).default(7) }).strict())) q: { days: number }) {
    return this.insights.diagnostics(id, q.days);
  }

  /** An ISP's whole workspace as a zip, e.g. for one that left and asks for its data. Owners only. */
  @PlatformRoles()
  @RequireStepUp()
  @Audit('tenant.export', 'tenant')
  @Get('tenants/:id/export.zip')
  async exportTenant(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const out = await this.exporter.build(id);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(out.zip);
  }

  // ---------- receiving (Till / bank for ISP → NetPort) ----------

  @Get('receiving')
  getReceiving() {
    return this.receiving.getOwner();
  }

  @Audit('receiving.update', 'platform_receiving')
  @Put('receiving')
  updateReceiving(@Body(zBody(receivingSchema)) b: z.infer<typeof receivingSchema>) {
    return this.receiving.update(b);
  }

  // ---------- ISP → platform payment claims ----------

  @Get('payments')
  async platformPayments(
    @Query(
      zBody(
        z
          .object({
            tenantId: z.uuid().optional(),
            status: z.enum(['pending_approval', 'processing', 'success', 'failed', 'rejected']).optional(),
            kind: z.enum(['saas_invoice', 'sms_credits', 'plan_start', 'ai_credits', 'prepay']).optional(),
          })
          .strict(),
      ),
    )
    q: { tenantId?: string; status?: 'pending_approval' | 'processing' | 'success' | 'failed' | 'rejected'; kind?: 'saas_invoice' | 'sms_credits' | 'plan_start' | 'ai_credits' | 'prepay' },
  ) {
    return listOf(await this.payments.list(q));
  }

  @Audit('saas.payment_approve', 'platform_payment')
  @PlatformRoles('finance')
  @Post('payments/:id/approve')
  approvePayment(
    @CurrentOwner() o: PlatformOwnerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ note: z.string().trim().max(500).optional() }).strict())) b: { note?: string },
  ) {
    return this.payments.approve(o, id, b.note);
  }

  @Audit('saas.payment_reject', 'platform_payment')
  @PlatformRoles('finance')
  @Post('payments/:id/reject')
  rejectPayment(
    @CurrentOwner() o: PlatformOwnerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ reason: z.string().trim().min(2).max(500) }).strict())) b: { reason: string },
  ) {
    return this.payments.reject(o, id, b.reason);
  }

  @Audit('saas.lifecycle_run', 'platform')
  @Post('billing/lifecycle/run')
  runLifecycle() {
    return this.lifecycle.runLifecycleTick();
  }

  @Audit('saas.grace_extend', 'tenant')
  @PlatformRoles('finance', 'support')
  @Post('tenants/:id/extend-grace')
  extendGrace(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ extraDays: z.coerce.number().int().min(1).max(90).default(14) }).strict())) b: { extraDays: number },
  ) {
    return this.lifecycle.extendGrace(id, b.extraDays);
  }

  @Audit('saas.purge_cancel', 'tenant')
  @PlatformRoles('finance')
  @Post('tenants/:id/cancel-purge')
  cancelPurge(@Param('id', ParseUUIDPipe) id: string) {
    return this.lifecycle.cancelPurge(id);
  }

  @Get('plans')
  async plans() {
    return listOf(await this.platform.listPlans());
  }

  @Audit('plan.update', 'platform_plan')
  @Patch('plans/:id')
  updatePlan(@Param('id') id: string, @Body(zBody(updatePlanSchema)) b: z.infer<typeof updatePlanSchema>) {
    const parsed = tier.safeParse(id);
    if (!parsed.success) throw badRequest('PLAN_NOT_FOUND', 'Unknown plan');
    return this.platform.updatePlan(parsed.data, b);
  }

  @Get('metrics')
  metrics() {
    return this.platform.metrics();
  }

  @Get('tenants')
  async tenants(@Query(zBody(listTenantsSchema)) q: z.infer<typeof listTenantsSchema>) {
    return listOf(await this.platform.listTenants(q));
  }

  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="tenants.csv"')
  @Get('tenants/export.csv')
  exportTenants() {
    return this.platform.exportTenantsCsv();
  }

  @Get('tenants/:id')
  tenant(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.getTenant(id);
  }

  @Audit('tenant.create', 'tenant')
  @Post('tenants')
  createTenant(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(createTenantSchema)) b: z.infer<typeof createTenantSchema>) {
    return this.platform.createTenant(o, b);
  }

  @Audit('tenant.second_isp_allow', 'tenant')
  @Post('tenants/:id/allow-second-isp')
  allowSecondIsp(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.platform.allowSecondIsp(o, id);
  }

  // ---------- demo ISPs: no bills, in no total, SMS only to chosen numbers (owners only) ----------

  @RequireStepUp()
  @Audit('tenant.demo_mark', 'tenant')
  @HttpCode(200)
  @Post('tenants/:id/demo')
  async markDemo(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(demoSchema)) b: z.infer<typeof demoSchema>) {
    const state = await this.demos.mark(o, id, b);
    return { state, tenant: await this.platform.getTenant(id) };
  }

  @RequireStepUp()
  @Audit('tenant.demo_approve', 'tenant')
  @HttpCode(200)
  @Post('tenants/:id/demo/approve')
  async approveDemo(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.demos.approve(o, id);
    return this.platform.getTenant(id);
  }

  @Audit('tenant.demo_refuse', 'tenant')
  @HttpCode(200)
  @Post('tenants/:id/demo/refuse')
  async refuseDemo(@Param('id', ParseUUIDPipe) id: string) {
    await this.demos.refuse(id);
    return this.platform.getTenant(id);
  }

  @RequireStepUp()
  @Audit('tenant.demo_numbers', 'tenant')
  @Put('tenants/:id/demo/numbers')
  async demoNumbers(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(demoSchema.pick({ smsNumbers: true }))) b: { smsNumbers: string[] }) {
    await this.demos.setNumbers(id, b.smsNumbers);
    return this.platform.getTenant(id);
  }

  @RequireStepUp()
  @Audit('tenant.demo_end', 'tenant')
  @HttpCode(200)
  @Post('tenants/:id/demo/end')
  async endDemo(@Param('id', ParseUUIDPipe) id: string) {
    await this.demos.end(id);
    return this.platform.getTenant(id);
  }

  @Audit('tenant.update', 'tenant')
  @Patch('tenants/:id')
  updateTenant(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(updateTenantSchema)) b: z.infer<typeof updateTenantSchema>) {
    return this.platform.updateTenant(id, b);
  }

  @Audit('tenant.upgrade', 'tenant')
  @PlatformRoles('finance')
  @Post('tenants/:id/plan')
  changePlan(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(z.object({ planTier: tier }).strict())) b: { planTier: z.infer<typeof tier> }) {
    return this.platform.changePlan(id, b.planTier);
  }

  @Audit('tenant.billing_override', 'tenant')
  @PlatformRoles('finance')
  @Post('tenants/:id/billing-override')
  setBillingOverride(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(billingOverrideSchema)) b: z.infer<typeof billingOverrideSchema>,
  ) {
    return this.platform.setBillingOverride(id, b);
  }

  @Audit('tenant.suspend', 'tenant')
  @Post('tenants/:id/suspend')
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(z.object({ reason: z.string().trim().min(3).max(200) }).strict())) b: { reason: string }) {
    return this.platform.setStatus(id, 'suspended', b.reason);
  }

  @Audit('tenant.reactivate', 'tenant')
  @Post('tenants/:id/reactivate')
  reactivate(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.setStatus(id, 'active');
  }

  @Audit('tenant.delete', 'tenant')
  @Delete('tenants/:id')
  deleteTenant(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.deleteTenant(id);
  }

  @Audit('tenant.restore', 'tenant')
  @Post('tenants/:id/restore')
  restoreTenant(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.restoreTenant(id);
  }

  @Get('tenants/:id/users')
  async tenantUsers(@Param('id', ParseUUIDPipe) id: string) {
    return listOf(await this.platform.listTenantUsers(id));
  }

  // ---------- billing (NetPort → ISP, KES) ----------

  @Get('invoices')
  async invoices(@Query(zBody(invoiceListSchema)) q: z.infer<typeof invoiceListSchema>) {
    return listOf(await this.platform.listInvoices(q));
  }

  @Audit('invoice.create', 'platform_invoice')
  @PlatformRoles('finance')
  @Post('invoices')
  createInvoice(@Body(zBody(createInvoiceSchema)) b: z.infer<typeof createInvoiceSchema>) {
    return this.platform.createInvoice(b.tenantId, b);
  }

  @Audit('invoice.mark_paid', 'platform_invoice')
  @PlatformRoles('finance')
  @Post('invoices/:id/mark-paid')
  markPaid(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(markPaidSchema)) b: z.infer<typeof markPaidSchema>) {
    return this.payments.markInvoicePaid(id, b.method, b.reference);
  }

  @Audit('invoice.void', 'platform_invoice')
  @PlatformRoles('finance')
  @Post('invoices/:id/void')
  voidInvoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.voidInvoice(id);
  }

  @Audit('billing.auto_suspend_run', 'platform')
  @Post('billing/auto-suspend')
  autoSuspend(@Body(zBody(z.object({ graceDays: z.coerce.number().int().min(1).max(365).default(30) }).strict())) b: { graceDays: number }) {
    return this.platform.runAutoSuspend(b.graceDays);
  }

  @Audit('billing.generate_monthly', 'platform')
  @PlatformRoles('finance')
  @Post('billing/generate-monthly')
  generateMonthly() {
    return this.invoicing.generateMonthly({ automatic: false });
  }

  /** Sends reviewed drafts to their ISPs. */
  @Audit('invoice.approve', 'platform_invoice')
  @PlatformRoles('finance')
  @Post('billing/approve')
  async approveInvoices(@Body(zBody(z.object({ ids: z.array(z.uuid()).min(1).max(1000) }).strict())) b: { ids: string[] }) {
    return listOf(await this.invoicing.approve(b.ids));
  }

  @Audit('invoice.adjust_draft', 'platform_invoice')
  @PlatformRoles('finance')
  @Patch('invoices/:id')
  adjustDraft(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ amountKes: zKes, notes: z.string().trim().max(500).optional() }).strict())) b: { amountKes: number; notes?: string },
  ) {
    return this.invoicing.adjustDraft(id, b.amountKes, b.notes);
  }

  // ---------- plan limits, usage and health ----------

  /** Health of every ISP, worst first. */
  @Get('health')
  async health() {
    return listOf(await this.ops.healthList());
  }

  @Get('tenants/:id/usage')
  tenantUsage(@Param('id', ParseUUIDPipe) id: string) {
    return this.ops.tenantUsage(id);
  }

  @Audit('tenant.entitlements', 'tenant')
  @Put('tenants/:id/entitlements')
  setEntitlements(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(z.object({ overrides: overridesSchema.nullable() }).strict())) b: { overrides: z.infer<typeof overridesSchema> | null }) {
    return this.platform.setEntitlementOverrides(id, b.overrides);
  }

  @Get('dunning-rules')
  async dunningRules() {
    return listOf(await this.platform.listDunningRules());
  }

  @Audit('dunning.rule_upsert', 'dunning_rule')
  @Put('dunning-rules')
  async upsertDunning(@Body(zBody(dunningSchema)) b: z.infer<typeof dunningSchema>) {
    return listOf(await this.platform.upsertDunningRule(b));
  }

  @Audit('dunning.rule_delete', 'dunning_rule')
  @Delete('dunning-rules/:id')
  async deleteDunning(@Param('id', ParseUUIDPipe) id: string) {
    return listOf(await this.platform.deleteDunningRule(id));
  }

  @Audit('dunning.run', 'platform')
  @PlatformRoles('finance')
  @Post('billing/dunning/run')
  runDunning() {
    return this.platform.runDunning();
  }

  // ---------- audit & owners ----------

  @Get('audit')
  async audit(@Query(zBody(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).strict())) q: { limit: number }) {
    return listOf(await this.platform.listAudit(q.limit));
  }

  @Get('security')
  async security(
    @Query(zBody(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).strict())) q: { limit: number },
  ) {
    return listOf(await this.platform.listSecurityEvents(q.limit));
  }

  @Get('owners')
  async owners() {
    return listOf(await this.insights.listTeam());
  }

  @Audit('owner.update', 'platform_user')
  @RequireStepUp()
  @Patch('owners/:id')
  updateOwner(
    @CurrentOwner() o: PlatformOwnerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ role: platformRole.optional(), status: z.enum(['active', 'disabled']).optional() }).strict())) b: { role?: PlatformRole; status?: 'active' | 'disabled' },
  ) {
    return this.insights.updateMember(o, id, b);
  }

  @Audit('owner.invite', 'platform_user')
  @Post('owners/invite')
  inviteOwner(
    @CurrentOwner() o: PlatformOwnerPrincipal,
    @Body(zBody(z.object({ email: zEmail, fullName: z.string().trim().min(2).max(120), role: platformRole.default('viewer') }).strict()))
    b: { email: string; fullName: string; role: PlatformRole },
  ) {
    return this.platform.inviteOwner(o, b);
  }

  // ---------- message balances ----------

  @Get('messaging/usage')
  messagingUsage(
    @Query(
      zBody(
        z
          .object({
            tenantId: z.uuid().optional(),
            from: z.string().datetime().optional(),
            to: z.string().datetime().optional(),
          })
          .strict(),
      ),
    )
    q: { tenantId?: string; from?: string; to?: string },
  ) {
    return this.platform.smsUsage(q);
  }

  @Get('tenants/:id/messaging')
  tenantMessaging(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.getTenantSmsBalance(id);
  }

  @Audit('messaging.credit', 'tenant_message_balance')
  @PlatformRoles('finance')
  @Post('tenants/:id/messaging/credit')
  creditMessaging(
    @CurrentOwner() o: PlatformOwnerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(
      zBody(
        z
          .object({
            amountKes: zMoney,
            note: z.string().trim().max(500).optional(),
          })
          .strict(),
      ),
    )
    b: { amountKes: number; note?: string },
  ) {
    return this.platform.creditTenantSms(id, { ...b, createdById: o.id });
  }

  @Audit('messaging.debit', 'tenant_message_balance')
  @PlatformRoles('finance')
  @Post('tenants/:id/messaging/debit')
  debitMessaging(
    @CurrentOwner() o: PlatformOwnerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(
      zBody(
        z
          .object({
            amountKes: zMoney,
            note: z.string().trim().max(500).optional(),
          })
          .strict(),
      ),
    )
    b: { amountKes: number; note?: string },
  ) {
    return this.platform.debitTenantSms(id, { ...b, createdById: o.id });
  }

  @Audit('messaging.pricing', 'tenant_message_balance')
  @PlatformRoles('finance')
  @Patch('tenants/:id/messaging/pricing')
  setMessagingPricing(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(
      zBody(
        z
          .object({
            priceKes: z.coerce.number().min(0.05).max(100).transform((v) => Math.round(v * 100) / 100).optional(),
            lowBalanceKes: z.coerce.number().min(0).max(1_000_000).optional(),
          })
          .strict(),
      ),
    )
    b: { priceKes?: number; lowBalanceKes?: number },
  ) {
    return this.platform.setTenantSmsPricing(id, b);
  }
}
