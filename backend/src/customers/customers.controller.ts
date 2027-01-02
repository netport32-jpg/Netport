import { seesHomes } from './customer-location.service';
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { listOf, zPageQuery } from '../common/pagination';
import { zBody, zEmail, zPhone, zPatch } from '../common/zod.pipe';
import { CreditService } from './control/credit.service';
import { customerFilters } from './bulk/bulk.controller';
import { CustomersService } from './customers.service';
import { eq } from 'drizzle-orm';
import { notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { customers, SUSPENSION_REASONS } from '../database/schema';
import { ConsentService } from '../messaging/consent.service';

const customerSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    phone: zPhone,
    email: z.union([z.literal(''), zEmail]).nullable().optional(),
    address: z.string().trim().max(200).nullable().optional(),
    area: z.string().trim().max(80).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    /** Labels used by package segments and filters; stored lower-case, unique. */
    tags: z
      .array(z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9 _-]{0,39}$/, 'Letters, numbers, spaces, - and _'))
      .max(20)
      .transform((t) => [...new Set(t)])
      .optional(),
    planId: z.uuid().optional(),
    /** The ISP's own fields (validated against their definitions); null clears one. */
    customFields: z.record(z.string().max(40), z.union([z.string().max(500), z.number(), z.boolean(), z.null()])).optional(),
  })
  .strict();
const customerPatchSchema = zPatch(customerSchema.omit({ planId: true }));

const listSchema = zPageQuery
  .extend(customerFilters)
  .strict();

/** `suspensionReason` is needed to suspend: only 'non_payment' is lifted by paying. `reason` is a free note. */
const statusSchema = z
  .object({ status: z.enum(['active', 'suspended']), reason: z.string().trim().max(200).optional(), suspensionReason: z.enum(SUSPENSION_REASONS).optional() })
  .strict();
const creditSchema = z
  .object({
    amount: z.coerce.number().int().min(-1_000_000).max(1_000_000).refine((v) => v !== 0, 'Amount cannot be zero'),
    note: z.string().trim().min(3).max(200),
    /** Made once per opened form: sending the same one again changes nothing. */
    requestKey: z.uuid().optional(),
  })
  .strict();
const planSchema = z.object({ planId: z.uuid() }).strict();
const consentSchema = z.object({ granted: z.boolean(), note: z.string().trim().min(3, 'Say how they agreed (call, form, in person)').max(200) }).strict();
const overridesSchema = z.object({ only: z.array(z.uuid()).max(200), hide: z.array(z.uuid()).max(200) }).strict();

@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly consent: ConsentService,
    private readonly db: DatabaseService,
    private readonly credits: CreditService,
  ) {}

  /** The areas in use, with how many customers each has: for the filter, and to write one the same way twice. */
  @RequirePermissions('customers.view')
  @Get('areas')
  async areas() {
    return { data: await this.customers.areas() };
  }

  /** Promotional-message consent and its history (proof for the regulator, §7.4). */
  @RequirePermissions('customers.search')
  @Get(':id/marketing-consent')
  consentHistory(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(async (tx) => {
      const [c] = await tx.select({ granted: customers.marketingConsent, at: customers.marketingConsentAt, source: customers.marketingConsentSource }).from(customers).where(eq(customers.id, id));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      return { granted: c.granted, at: c.at?.toISOString() ?? null, source: c.source, history: await this.consent.history(tx, id) };
    });
  }

  /** Staff record consent the customer gave them (or withdrew): a note on how is required. */
  @RequirePermissions('customers.edit')
  @Audit('customer.marketing_consent', 'customer')
  @Put(':id/marketing-consent')
  setConsent(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(consentSchema)) b: z.infer<typeof consentSchema>) {
    return this.db.tx(async (tx) => {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, id));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const changed = await this.consent.set(tx, s.tenantId, id, b.granted, 'staff', { type: 'staff', id: s.id }, b.note);
      return { granted: b.granted, changed };
    });
  }

  @RequirePermissions('customers.view')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal, @Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.customers.list(q, { seeHomes: seesHomes(s) });
  }

  @RequirePermissions('customers.edit')
  @Audit('customer.create', 'customer')
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(customerSchema)) b: z.infer<typeof customerSchema>) {
    return this.customers.create(s, b);
  }

  @RequirePermissions('customers.search')
  @Get(':id')
  detail(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.customers.detail(s, id);
  }

  @RequirePermissions('customers.search')
  @Get(':id/plan-changes')
  async planChanges(@Param('id', ParseUUIDPipe) id: string) {
    return listOf(await this.customers.planChanges(id));
  }

  @RequirePermissions('customers.search', 'plans.view')
  @Get(':id/plan-overrides')
  planOverrides(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.planOverrides(id);
  }

  @RequirePermissions('customers.edit', 'plans.manage')
  @Audit('customer.plan_overrides_set', 'customer')
  @Put(':id/plan-overrides')
  setPlanOverrides(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(overridesSchema)) b: z.infer<typeof overridesSchema>) {
    return this.customers.setPlanOverrides(s.tenantId, id, b);
  }

  @RequirePermissions('customers.edit')
  @Audit('customer.update', 'customer')
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(customerPatchSchema)) b: z.infer<typeof customerPatchSchema>) {
    return this.customers.update(id, b);
  }

  @RequirePermissions('customers.suspend')
  @Audit('customer.status', 'customer')
  @Patch(':id/status')
  setStatus(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(statusSchema)) b: z.infer<typeof statusSchema>) {
    return this.customers.setStatus(s, id, b.status, b.reason, b.suspensionReason);
  }

  @RequirePermissions('customers.edit')
  @Audit('customer.delete', 'customer')
  @Delete(':id')
  remove(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.customers.remove(s, id);
  }

  /** Up to the ISP's daily limit per person it happens now; above it, it waits for someone else. */
  @RequirePermissions('customers.edit', 'payments.approve')
  @Post(':id/credit')
  adjustCredit(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(creditSchema)) b: z.infer<typeof creditSchema>) {
    return this.credits.adjust(s, id, b);
  }

  /** Price and timing of a plan change before committing (upgrade now / booked for next period). */
  @RequirePermissions('customers.search')
  @Get(':id/plan-change/quote')
  planChangeQuote(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Query(zBody(planSchema)) q: z.infer<typeof planSchema>) {
    return this.customers.quotePlanChangeFor(s.tenantId, id, q.planId);
  }

  /** Cancels a booked plan change; its price returns to the customer's credit. */
  @RequirePermissions('customers.edit')
  @Audit('customer.plan_change_cancel', 'customer')
  @Delete(':id/plan-change')
  cancelPlanChange(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.customers.cancelPlanChange(s.tenantId, id, 'staff');
  }

  /** Switches the customer's plan by raising an invoice for it; service changes when it's paid. */
  @RequirePermissions('customers.edit')
  @Audit('customer.plan_change', 'customer')
  @Post(':id/subscription')
  changePlan(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(planSchema)) b: z.infer<typeof planSchema>) {
    return this.customers.changePlan(s, id, b.planId);
  }
}
