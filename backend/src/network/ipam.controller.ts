import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { IpamService, type PoolInput } from './ipam.service';

const poolSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    cidr: z.string().trim().min(9).max(18),
    gateway: z.string().trim().max(15).nullable().optional(),
    purpose: z.enum(['customer_static', 'infrastructure', 'other']).optional(),
    siteId: z.uuid().nullable().optional(),
    reserved: z.array(z.string().trim().max(15)).max(256).optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

/** Network → IP addresses. */
@Principals('staff')
@Controller('ip-pools')
export class IpamController {
  constructor(private readonly ipam: IpamService) {}

  @RequirePermissions('network.view')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal) {
    return this.ipam.list(s.tenantId);
  }

  @RequirePermissions('network.view')
  @Get(':id')
  detail(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.ipam.detail(s.tenantId, id);
  }

  @RequirePermissions('network.manage')
  @Audit('ip_pool.create', 'ip_pool')
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(poolSchema)) b: PoolInput) {
    return this.ipam.create(s.tenantId, b);
  }

  @RequirePermissions('network.manage')
  @Audit('ip_pool.update', 'ip_pool')
  @Put(':id')
  update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(poolSchema)) b: PoolInput) {
    return this.ipam.update(s.tenantId, id, b);
  }

  @RequirePermissions('network.manage')
  @Audit('ip_pool.delete', 'ip_pool')
  @Delete(':id')
  remove(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.ipam.remove(s.tenantId, id);
  }

  @RequirePermissions('network.manage')
  @Audit('ip.assign', 'service_account')
  @Post('assign')
  assign(
    @CurrentStaff() s: StaffPrincipal,
    @Body(zBody(z.object({ username: z.string().trim().min(1).max(120), ip: z.string().trim().max(15).nullable().optional(), poolId: z.uuid().optional() }).strict()))
    b: { username: string; ip?: string | null; poolId?: string },
  ) {
    return this.ipam.assign(s.tenantId, b);
  }
}
