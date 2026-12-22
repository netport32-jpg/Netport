import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService } from '../database/database.service';
import { customers, planAllowlist, plans } from '../database/schema';
import { PackageCatalogService } from './package-catalog.service';
import { Audit, CurrentPrincipal, Principals, Public, RequirePermissions } from '../common/decorators';
import type { Principal } from '../common/principal';
import { listOf } from '../common/pagination';
import { notFound } from '../common/errors';
import { zBody, zKes, zPatch } from '../common/zod.pipe';
import { TenantResolver } from '../tenancy/tenant-resolver.service';
import { toPlanDto, toPublicPlanDto } from './plan.dto';
import { approxDays, VALIDITY_UNITS } from '../billing/period';

export type PlanRow = typeof plans.$inferSelect;

/** Wire shape of a package (matches frontend `Plan`). */
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM');
const mbps = z.coerce.number().int().min(1).max(100_000);
const uuidList = z.array(z.uuid()).max(500);

const packageFields = {
  name: z.string().trim().min(2).max(40),
  kind: z.enum(['pppoe', 'hotspot', 'static']),
  speedMbps: mbps,
  uploadMbps: mbps.nullable(),
  burst: z
    .object({ downMbps: mbps, upMbps: mbps, thresholdPct: z.coerce.number().int().min(10).max(100), seconds: z.coerce.number().int().min(1).max(3600) })
    .strict()
    .nullable(),
  price: zKes,
  validity: z.object({ unit: z.enum(VALIDITY_UNITS), value: z.coerce.number().int().min(1).max(1000) }).strict(),
  /** Legacy input: days. Ignored when `validity` is given. */
  billingCycleDays: z.coerce.number().int().min(1).max(365),
  validityMode: z.enum(['continuous', 'pausable']),
  dataCapMb: z.coerce.number().int().min(1).max(100_000_000).nullable(),
  fupMbps: mbps.nullable(),
  timeWindow: z.object({ start: hhmm, end: hhmm }).strict().refine((w) => w.start !== w.end, 'Start and end must differ').nullable(),
  deviceLimit: z.coerce.number().int().min(1).max(50),
  antiTethering: z.boolean(),
  description: z.string().trim().max(300),
  features: z.array(z.string().trim().min(1).max(80)).max(20),
  isActive: z.boolean(),
  isPopular: z.boolean(),
  badge: z.string().trim().min(1).max(20).nullable(),
  sortOrder: z.coerce.number().int().min(0).max(1000),
  serviceProfile: z.string().trim().max(64).nullable(),
  visibleOn: z.array(z.enum(['portal', 'app', 'reseller'])).max(3),
  siteIds: uuidList.nullable(),
  visibility: z.enum(['public', 'hidden', 'segment', 'allowlist', 'grandfathered']),
  visibilityRules: z
    .object({
      tags: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(50).optional(),
      siteIds: uuidList.optional(),
      nasIds: uuidList.optional(),
      serviceTypes: z.array(z.enum(['pppoe', 'hotspot'])).max(2).optional(),
      statuses: z.array(z.enum(['pending', 'active', 'expired', 'suspended'])).max(4).optional(),
      minTenureDays: z.coerce.number().int().min(0).max(3650).optional(),
      boughtPlanIds: uuidList.optional(),
    })
    .strict()
    .nullable(),
};

type PackageInput = { [K in keyof typeof packageFields]?: z.infer<(typeof packageFields)[K]> };

/** Cross-field rules shared by create and patch (patch is checked against the merged row). */
function checkPackage(p: PackageInput, ctx: z.RefinementCtx) {
  const down = p.speedMbps;
  const up = p.uploadMbps ?? down;
  if (p.burst && down && up && (p.burst.downMbps <= down || p.burst.upMbps <= up)) {
    ctx.addIssue({ code: 'custom', path: ['burst'], message: 'Burst rates must be above the normal speed' });
  }
  if (p.fupMbps && down && p.fupMbps >= down) ctx.addIssue({ code: 'custom', path: ['fupMbps'], message: 'Speed after the data cap must be below the normal speed' });
  if (p.fupMbps && !p.dataCapMb) ctx.addIssue({ code: 'custom', path: ['fupMbps'], message: 'Set a data cap to use a reduced speed after it' });
  if (p.visibility === 'segment' && !Object.values(p.visibilityRules ?? {}).some((v) => (Array.isArray(v) ? v.length : v !== undefined))) {
    ctx.addIssue({ code: 'custom', path: ['visibilityRules'], message: 'Add at least one rule for who sees this package' });
  }
}

const planSchema = z
  .object(packageFields)
  .partial()
  .required({ name: true, speedMbps: true, price: true })
  .strict()
  .superRefine(checkPackage);
const planPatchSchema = zPatch(z.object(packageFields));

/** Column values from API input: validity drives billing_cycle_days (legacy readers). */
function toColumns(b: PackageInput): Partial<typeof plans.$inferInsert> {
  const { validity, billingCycleDays, ...rest } = b;
  const v = validity ?? (billingCycleDays ? { unit: 'days' as const, value: billingCycleDays } : undefined);
  return { ...rest, ...(v ? { validityUnit: v.unit, validityValue: v.value, billingCycleDays: approxDays(v) } : {}) };
}

const publicQuery = z.object({ nasId: z.uuid().optional() }).strict();
const previewQuery = z.object({ channel: z.enum(['portal', 'app', 'reseller']).default('app') }).strict();
const allowlistBody = z.object({ customerIds: z.array(z.uuid()).max(5000) }).strict();

@Controller()
export class PlansController {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenants: TenantResolver,
    private readonly catalog: PackageCatalogService,
  ) {}

  /** Staff see every package; subscribers see their own catalogue (visibility rules, §21). */
  @Principals('staff', 'subscriber')
  @Get('plans')
  async list(@CurrentPrincipal() p: Principal) {
    if (p.type === 'staff') {
      if (!p.permissions.has('plans.view')) return listOf([]);
      const rows = await this.db.tx((tx) => tx.select().from(plans).where(isNull(plans.deletedAt)).orderBy(asc(plans.sortOrder), asc(plans.price)));
      return listOf(rows.map(toPlanDto));
    }
    const entries = await this.db.tx((tx) => this.catalog.visibleFor(tx, { channel: 'app', customerId: p.id }));
    return listOf(entries.map((e) => ({ ...toPublicPlanDto(e.plan), isCurrent: e.availability === 'renew' })));
  }

  /** Public catalogue for the tenant's portal (resolved by subdomain / X-Tenant-Slug), optionally for one router. */
  @Public()
  @Get('public/plans')
  async publicList(@Req() req: Request, @Query(zBody(publicQuery)) q: z.infer<typeof publicQuery>) {
    const tenant = await this.tenants.require(req);
    const entries = await this.db.withTenant(tenant.id, (tx) => this.catalog.visibleFor(tx, { channel: 'portal', nasId: q.nasId ?? null }));
    return listOf(entries.map((e) => toPublicPlanDto(e.plan)));
  }

  /** "View catalogue as…" a customer (staff preview of exactly what they would see). */
  @RequirePermissions('plans.view', 'customers.search')
  @Get('customers/:customerId/catalog')
  async previewFor(@Param('customerId', ParseUUIDPipe) customerId: string, @Query(zBody(previewQuery)) q: z.infer<typeof previewQuery>) {
    const entries = await this.db.tx((tx) => this.catalog.visibleFor(tx, { channel: q.channel, customerId }));
    return listOf(entries.map((e) => ({ ...toPlanDto(e.plan), isCurrent: e.availability === 'renew' })));
  }

  /** Customers who may buy an `allowlist` package. Replaces the list. */
  @RequirePermissions('plans.view')
  @Get('plans/:id/allowlist')
  async allowlist(@Param('id', ParseUUIDPipe) id: string) {
    const rows = await this.db.tx((tx) =>
      tx
        .select({ id: customers.id, fullName: customers.fullName, accountNumber: customers.accountNumber })
        .from(planAllowlist)
        .innerJoin(customers, eq(customers.id, planAllowlist.customerId))
        .where(eq(planAllowlist.planId, id)),
    );
    return listOf(rows);
  }

  @RequirePermissions('plans.manage')
  @Audit('plan.allowlist_set', 'plan')
  @Put('plans/:id/allowlist')
  async setAllowlist(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(allowlistBody)) b: z.infer<typeof allowlistBody>) {
    const tenantId = (p as { tenantId: string }).tenantId;
    return this.db.tx(async (tx) => {
      const [plan] = await tx.select({ id: plans.id }).from(plans).where(and(eq(plans.id, id), isNull(plans.deletedAt)));
      if (!plan) throw notFound('Plan');
      const ids = [...new Set(b.customerIds)];
      if (ids.length) {
        const found = await tx.select({ id: customers.id }).from(customers).where(and(inArray(customers.id, ids), isNull(customers.deletedAt)));
        if (found.length !== ids.length) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      }
      await tx.delete(planAllowlist).where(eq(planAllowlist.planId, id));
      if (ids.length) await tx.insert(planAllowlist).values(ids.map((customerId) => ({ tenantId, planId: id, customerId })));
      return { count: ids.length };
    });
  }

  @RequirePermissions('plans.manage')
  @Audit('plan.create', 'plan')
  @Post('plans')
  async create(@CurrentPrincipal() p: Principal, @Body(zBody(planSchema)) body: z.infer<typeof planSchema>) {
    const tenantId = (p as { tenantId: string }).tenantId;
    const [row] = await this.db.tx((tx) => tx.insert(plans).values({ ...toColumns(body), name: body.name, speedMbps: body.speedMbps, price: body.price, tenantId }).returning());
    return toPlanDto(row);
  }

  @RequirePermissions('plans.manage')
  @Audit('plan.update', 'plan')
  @Patch('plans/:id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(planPatchSchema)) body: z.infer<typeof planPatchSchema>) {
    const row = await this.db.tx(async (tx) => {
      const [current] = await tx.select().from(plans).where(and(eq(plans.id, id), isNull(plans.deletedAt))).for('update');
      if (!current) throw notFound('Plan');
      const merged = { ...toPlanDto(current), ...body } as PackageInput;
      const check = z.object({}).passthrough().superRefine((_, ctx) => checkPackage(merged, ctx)).safeParse({});
      if (!check.success) throw check.error;
      const [updated] = await tx.update(plans).set(toColumns(body)).where(eq(plans.id, id)).returning();
      return updated;
    });
    return toPlanDto(row);
  }

  /** Soft delete: existing subscriptions keep their plan; it disappears from catalogues. */
  @RequirePermissions('plans.manage')
  @Audit('plan.delete', 'plan')
  @Delete('plans/:id')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const [row] = await this.db.tx((tx) =>
      tx
        .update(plans)
        .set({ deletedAt: new Date(), isActive: false })
        .where(and(eq(plans.id, id), isNull(plans.deletedAt)))
        .returning({ id: plans.id }),
    );
    if (!row) throw notFound('Plan');
    return { success: true };
  }
}
