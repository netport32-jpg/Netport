import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Res } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { staffUsers } from '../database/schema';
import { zBody } from '../common/zod.pipe';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { Audit, CurrentStaff, RequireAnyPermission, RequireStepUp, Principals } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import type { PermissionCode } from '../common/permissions';
import { badRequest, forbidden } from '../common/errors';
import { listOf } from '../common/pagination';
import { DataExportService } from './data-export.service';
import { RecycleService, type RecycleKind } from './recycle.service';

/** Who may see and restore each kind: the same people who may delete it. */
const KIND_PERMISSION: Record<RecycleKind, PermissionCode> = {
  customer: 'customers.edit',
  plan: 'plans.manage',
  voucher: 'vouchers.manage',
  campaign: 'campaigns.manage',
};
const kindSchema = z.enum(['customer', 'plan', 'voucher', 'campaign']);
const navPinsSchema = z.object({ pins: z.array(z.string().regex(/^\/admin(\/[a-z0-9-]+){0,3}$/)).max(6) }).strict();

/** The ISP's own data: download all of it, and bring back what was deleted by mistake. */
@Controller('workspace')
export class WorkspaceController {
  constructor(
    private readonly exporter: DataExportService,
    private readonly recycle: RecycleService,
    private readonly db: DatabaseService,
  ) {}

  /** The menu shortcuts this person pinned to the top of their sidebar (up to 6 admin paths). */
  @Principals('staff')
  @Get('nav-pins')
  async navPins(@CurrentStaff() s: StaffPrincipal) {
    const [row] = await this.db.withTenant(s.tenantId, (tx) =>
      tx.select({ pins: staffUsers.navPins }).from(staffUsers).where(and(eq(staffUsers.id, s.id), eq(staffUsers.tenantId, s.tenantId))),
    );
    return { pins: row?.pins ?? [] };
  }

  @Principals('staff')
  @Put('nav-pins')
  async setNavPins(@CurrentStaff() s: StaffPrincipal, @Body(zBody(navPinsSchema)) b: { pins: string[] }) {
    // A support visit must not rearrange the ISP's own staff menus.
    if (s.support) throw forbidden('Support visits cannot change shortcuts', 'SUPPORT_NOT_ALLOWED');
    const pins = [...new Set(b.pins)];
    await this.db.withTenant(s.tenantId, (tx) =>
      tx.update(staffUsers).set({ navPins: pins }).where(and(eq(staffUsers.id, s.id), eq(staffUsers.tenantId, s.tenantId))),
    );
    return { pins };
  }

  /** The whole workspace as CSV files in one zip. Owner only, with a fresh second factor. */
  @Principals('staff')
  @RequireStepUp()
  @Throttle({ default: { limit: 3, ttl: 3_600_000 } })
  @Audit('workspace.export', 'workspace')
  @Get('export.zip')
  async export(@CurrentStaff() s: StaffPrincipal, @Res() res: Response) {
    if (!s.isOwner || s.support) throw forbidden('Only the workspace owner can download all data', 'OWNER_ONLY');
    const out = await this.exporter.build(s.tenantId);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(out.zip);
  }

  @RequireAnyPermission('customers.edit', 'plans.manage', 'vouchers.manage', 'campaigns.manage')
  @Get('deleted')
  async deleted(@CurrentStaff() s: StaffPrincipal) {
    const all = await this.recycle.list(s.tenantId);
    return listOf(all.filter((i) => s.permissions.has(KIND_PERMISSION[i.kind])));
  }

  @RequireAnyPermission('customers.edit', 'plans.manage', 'vouchers.manage', 'campaigns.manage')
  @Audit('workspace.restore', 'workspace')
  @Post('deleted/:kind/:id/restore')
  @HttpCode(200)
  restore(@CurrentStaff() s: StaffPrincipal, @Param('kind') kindRaw: string, @Param('id', ParseUUIDPipe) id: string) {
    const parsed = kindSchema.safeParse(kindRaw);
    if (!parsed.success) throw badRequest('BAD_KIND', 'Unknown kind');
    const kind = parsed.data;
    if (!s.permissions.has(KIND_PERMISSION[kind])) throw forbidden(`Missing permission: ${KIND_PERMISSION[kind]}`, 'MISSING_PERMISSION');
    return this.recycle.restore(s.tenantId, kind, id);
  }
}
