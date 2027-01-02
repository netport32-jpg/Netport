import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions, RequireStepUp } from '../common/decorators';
import { assertStepUp } from '../common/step-up';
import type { StaffPrincipal } from '../common/principal';
import { listOf, zPageQuery } from '../common/pagination';
import { zBody, zEmail, zPhone, zPatch } from '../common/zod.pipe';
import { StaffService } from './staff.service';

const staffSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    /** Leave out for a field member who never signs in (installer, rigger). */
    email: zEmail.nullable().optional(),
    phone: zPhone.nullable().optional(),
    department: z.string().trim().max(60).nullable().optional(),
    roleIds: z.array(z.uuid()).max(10).default([]),
  })
  .strict();
const staffPatchSchema = zPatch(staffSchema.omit({ email: true }));
const grantSchema = z.object({ email: zEmail, roleIds: z.array(z.uuid()).max(10).default([]) }).strict();
const statusSchema = z.object({ status: z.enum(['active', 'suspended']) }).strict();
const cloneSchema = z
  .object({ sourceRoleId: z.uuid(), name: z.string().trim().min(2).max(60), description: z.string().trim().max(200).optional() })
  .strict();
const permissionsSchema = z.object({ permissions: z.array(z.string().max(60)).max(100) }).strict();
const limitsSchema = z.object({ extendDays: z.number().int().min(0).max(366).nullable() }).strict();
const auditQuery = zPageQuery
  .extend({
    actorId: z.uuid().optional(),
    action: z.string().trim().max(60).optional(),
    targetType: z.string().trim().max(60).optional(),
    /** Time window (ISO 8601); `from` inclusive, `to` exclusive. */
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || new Date(q.from) < new Date(q.to), { message: '"from" must be before "to"', path: ['to'] });

@Controller()
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @RequirePermissions('staff.view')
  @Get('staff')
  async list() {
    return listOf(await this.staff.list());
  }

  /** Creates an invited staff member and emails them an invitation link (72h). */
  @RequirePermissions('staff.manage')
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Audit('staff.invite', 'staff_user')
  @Post('staff/invite')
  invite(@CurrentStaff() s: StaffPrincipal, @Body(zBody(staffSchema)) b: z.infer<typeof staffSchema>) {
    return this.staff.invite(s, b);
  }

  @RequirePermissions('staff.manage')
  @RequireStepUp()
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Audit('staff.grant_access', 'staff_user')
  @Post('staff/:id/grant-access')
  grantAccess(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(grantSchema)) b: z.infer<typeof grantSchema>) {
    return this.staff.grantAccess(s, id, b);
  }

  @RequirePermissions('staff.manage')
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Audit('staff.invite_resend', 'staff_user')
  @Post('staff/:id/resend-invite')
  resend(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.staff.resendInvite(s, id);
  }

  @RequirePermissions('staff.manage')
  @Audit('staff.update', 'staff_user')
  @Patch('staff/:id')
  update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(staffPatchSchema)) b: z.infer<typeof staffPatchSchema>) {
    if (b.roleIds !== undefined) assertStepUp(s);
    return this.staff.update(s, id, b);
  }

  @RequirePermissions('staff.manage')
  @RequireStepUp()
  @Audit('staff.status', 'staff_user')
  @Post('staff/:id/status')
  setStatus(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(statusSchema)) b: z.infer<typeof statusSchema>) {
    return this.staff.setStatus(s, id, b.status);
  }

  /** Where a team member is signed in (MASTER_PLAN §7.3). */
  @RequirePermissions('staff.manage')
  @Get('staff/:id/sessions')
  async sessions(@Param('id', ParseUUIDPipe) id: string) {
    return listOf(await this.staff.sessionsOf(id));
  }

  @RequirePermissions('staff.manage')
  @Audit('staff.sessions_revoked', 'staff_user')
  @Post('staff/:id/sessions/revoke')
  revokeSessions(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.staff.revokeSessionsOf(s, id);
  }

  /** Lost phone: removes their authenticator apps and passkeys so they set up again at next sign-in. */
  @RequirePermissions('staff.manage')
  @RequireStepUp()
  @Audit('staff.mfa_reset', 'staff_user')
  @Post('staff/:id/mfa/reset')
  resetMfa(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.staff.resetMfaOf(s, id);
  }

  // ---------- roles ----------

  @RequirePermissions('staff.view')
  @Get('roles')
  async roles(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.staff.listRoles(s.tenantId));
  }

  @RequirePermissions('roles.manage')
  @Get('permissions')
  async permissions(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.staff.permissionCatalogue(s.tenantId));
  }

  @RequirePermissions('roles.manage')
  @Audit('role.clone', 'role')
  @Post('roles/clone')
  clone(@CurrentStaff() s: StaffPrincipal, @Body(zBody(cloneSchema)) b: z.infer<typeof cloneSchema>) {
    return this.staff.cloneRole(s, b.sourceRoleId, b.name, b.description);
  }

  @RequirePermissions('roles.manage')
  @RequireStepUp()
  @Audit('role.update', 'role')
  @Put('roles/:id/permissions')
  setPermissions(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(permissionsSchema)) b: z.infer<typeof permissionsSchema>) {
    return this.staff.setRolePermissions(s, id, b.permissions);
  }

  @RequirePermissions('roles.manage')
  @RequireStepUp()
  @Audit('role.limits', 'role')
  @Put('roles/:id/limits')
  setLimits(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(limitsSchema)) b: z.infer<typeof limitsSchema>) {
    return this.staff.setRoleLimits(s, id, b);
  }

  @RequirePermissions('roles.manage')
  @RequireStepUp()
  @Audit('role.delete', 'role')
  @Delete('roles/:id')
  deleteRole(@Param('id', ParseUUIDPipe) id: string) {
    return this.staff.deleteRole(id);
  }

  // ---------- audit ----------

  @RequirePermissions('audit.view')
  @Get('audit')
  audit(@Query(zBody(auditQuery)) q: z.infer<typeof auditQuery>) {
    return this.staff.audit(q);
  }
}
