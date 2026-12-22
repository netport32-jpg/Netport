import { Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Audit, CurrentStaff, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { zBody, zPatch } from '../common/zod.pipe';
import { DatabaseService } from '../database/database.service';
import { CompensationService } from './compensation.service';
import { COMPLIANCE_SECTIONS, ComplianceService } from './compliance.service';

const uuids = z.array(z.uuid()).max(5000);
const filtersSchema = z
  .object({
    onlineWithinMinutes: z.number().int().min(5).max(24 * 60).nullable().optional(),
    serviceTypes: z.array(z.enum(['pppoe', 'hotspot'])).max(2).optional(),
    planIds: z.array(z.uuid()).max(100).optional(),
    siteIds: z.array(z.uuid()).max(100).optional(),
    nasIds: z.array(z.uuid()).max(200).optional(),
    includeLapsed: z.boolean().optional(),
    minTenureDays: z.number().int().min(1).max(3650).nullable().optional(),
    include: uuids.optional(),
    exclude: uuids.optional(),
  })
  .strict();

const grantSchema = z.union([
  z.object({ kind: z.literal('time'), mode: z.literal('fixed'), seconds: z.number().int().min(3600).max(90 * 86_400) }).strict(),
  z.object({ kind: z.literal('time'), mode: z.literal('outage'), unit: z.enum(['hour', 'day']) }).strict(),
  z.object({ kind: z.literal('credit'), amount: z.number().int().min(1).max(100_000) }).strict(),
]);

const baseRun = {
  incidentId: z.uuid().nullable().optional(),
  filters: filtersSchema.default({}),
  grant: grantSchema,
  message: z.string().trim().min(10).max(320).nullable().optional(),
  notifyInApp: z.boolean().default(true),
  notifySms: z.boolean().default(false),
};
const previewSchema = z.object(baseRun).strict();
const createSchema = z.object({ ...baseRun, title: z.string().trim().min(3).max(140), note: z.string().trim().max(500).nullable().optional() }).strict();
const updateSchema = zPatch(z.object({ ...baseRun, title: z.string().trim().min(3).max(140), note: z.string().trim().max(500).nullable(), filters: filtersSchema })).strict();
const decideSchema = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).strict();
const listSchema = zPageQuery.extend({ status: z.enum(['open', 'draft', 'requested', 'approved', 'applying', 'applied', 'rejected', 'cancelled']).optional() }).strict();

const policySchema = zPatch(
  z.object({
    enabled: z.boolean(),
    minHours: z.number().min(0.5).max(72),
    unit: z.enum(['hour', 'day']),
    onlyOnline: z.boolean(),
    onlineWindowMinutes: z.number().int().min(5).max(24 * 60),
    autoApply: z.boolean(),
    approvalAbove: z.number().int().min(0).max(10_000_000),
    notify: z.boolean(),
  }),
).strict();

const monthSchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must look like 2026-12') }).strict();
const csvSchema = monthSchema.extend({ section: z.enum(COMPLIANCE_SECTIONS) }).strict();

/** Planners and approvers both need to see runs (approvers can't plan; planners can't approve). */
const SEE_COMPENSATION = ['compensation.manage', 'compensation.approve'] as const;

/** Customers → Compensation (§26) and the automatic outage-credit policy (§8.2). */
@Controller('compensation')
export class CompensationController {
  constructor(
    private readonly comp: CompensationService,
    private readonly db: DatabaseService,
  ) {}

  @RequireAnyPermission(...SEE_COMPENSATION)
  @Get()
  list(@Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.comp.list(q);
  }

  @RequireAnyPermission(...SEE_COMPENSATION)
  @Get('policy')
  policy(@CurrentStaff() s: StaffPrincipal) {
    return this.db.tx((tx) => this.comp.policy(tx, s.tenantId));
  }

  @RequirePermissions('settings.manage')
  @Put('policy')
  setPolicy(@CurrentStaff() s: StaffPrincipal, @Body(zBody(policySchema)) b: z.infer<typeof policySchema>) {
    return this.comp.setPolicy(s.tenantId, b);
  }

  @RequirePermissions('compensation.manage')
  @Post('preview')
  preview(@CurrentStaff() s: StaffPrincipal, @Body(zBody(previewSchema)) b: z.infer<typeof previewSchema>) {
    return this.comp.preview(s.tenantId, b);
  }

  @RequirePermissions('compensation.manage')
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) b: z.infer<typeof createSchema>) {
    return this.comp.create(s, b);
  }

  /** Customer timeline: what this customer was given, and why. */
  @RequirePermissions('customers.search')
  @Get('customers/:customerId')
  forCustomer(@Param('customerId', ParseUUIDPipe) customerId: string) {
    return this.comp.forCustomer(customerId);
  }

  @RequireAnyPermission(...SEE_COMPENSATION)
  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.comp.detail(id);
  }

  @RequireAnyPermission(...SEE_COMPENSATION)
  @Get(':id/customers')
  grants(@Param('id', ParseUUIDPipe) id: string, @Query(zBody(zPageQuery.strict())) q: z.infer<typeof zPageQuery>) {
    return this.comp.grants(id, q);
  }

  @RequirePermissions('compensation.manage')
  @Patch(':id')
  update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(updateSchema)) b: z.infer<typeof updateSchema>) {
    return this.comp.updateDraft(s, id, b);
  }

  /** Freeze the list; inside the threshold this also approves and starts applying. */
  @RequirePermissions('compensation.manage')
  @Post(':id/request')
  request(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.comp.request(s, id);
  }

  @RequirePermissions('compensation.approve')
  @Post(':id/decide')
  decide(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(decideSchema)) b: z.infer<typeof decideSchema>) {
    return this.comp.decide(s, id, b.approve, b.note);
  }

  @RequirePermissions('compensation.manage')
  @Delete(':id')
  cancel(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.comp.cancel(s, id);
  }
}

/** Reports → Compliance (§8.2): what the regulator and the MNSP annual report ask for. */
@Controller('compliance')
export class ComplianceController {
  constructor(private readonly compliance: ComplianceService) {}

  @RequirePermissions('compliance.export')
  @Get('report')
  report(@CurrentStaff() s: StaffPrincipal, @Query(zBody(monthSchema)) q: z.infer<typeof monthSchema>) {
    return this.compliance.report(s.tenantId, q.month);
  }

  @RequirePermissions('compliance.export')
  @Audit('compliance.export', 'tenant')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Get('export.csv')
  async export(@CurrentStaff() s: StaffPrincipal, @Query(zBody(csvSchema)) q: z.infer<typeof csvSchema>, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Disposition', `attachment; filename="compliance-${q.month}-${q.section}.csv"`);
    return this.compliance.csv(s.tenantId, q.month, q.section);
  }
}
