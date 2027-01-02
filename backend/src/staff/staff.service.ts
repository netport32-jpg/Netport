import { EntitlementsService } from '../entitlements/entitlements.service';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { currentStore } from '../common/context';
import { DatabaseService, type Tx } from '../database/database.service';
import { isTaxCode, shownCodes, taxOpen } from '../tax/tax-open';
import { auditLogs, mfaFactors, permissions, staffRoleAssignments, staffRolePermissions, staffRoles, staffUsers, tenants } from '../database/schema';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { withoutLegacy, PERMISSION_CODES, type RoleLimits } from '../common/permissions';
import { offsetOf, paged } from '../common/pagination';
import { AuthService } from '../auth/auth.service';
import { SessionService } from '../auth/session.service';
import { AccountNoticesService } from '../auth/account-notices.service';
import { MfaService } from '../auth/mfa/mfa.service';

type StaffRow = typeof staffUsers.$inferSelect;
type RoleRow = typeof staffRoles.$inferSelect;

export function toStaffDto(s: StaffRow, roleIds: string[], mfaEnrolled?: boolean) {
  return {
    id: s.id,
    ispId: s.tenantId,
    fullName: s.fullName,
    email: s.email,
    phone: s.phone ?? undefined,
    department: s.department ?? undefined,
    /** Short code customers type in the app to rate this person (Reports → Team performance). */
    reviewCode: s.reviewCode,
    /** Per-ISP number customers can also find them by ("No. 12"). */
    staffNumber: s.staffNumber,
    /** False for field staff added without an email: they are rated and assigned jobs but never sign in. */
    canSignIn: s.email !== null,
    status: s.status,
    isOwner: s.isOwner,
    roleIds,
    lastSeenAt: s.lastSeenAt?.toISOString(),
    lastLoginAt: s.lastLoginAt?.toISOString(),
    createdAt: s.createdAt.toISOString(),
    mfaEnrolled,
    /** Set when two-step sign-in is required but not set up yet. */
    mfaSetupBy: !mfaEnrolled && s.mfaGraceUntil ? s.mfaGraceUntil.toISOString() : undefined,
  };
}

export function toRoleDto(r: RoleRow, perms: string[]) {
  return {
    id: r.id,
    ispId: r.tenantId,
    name: r.name,
    slug: r.slug,
    description: r.description,
    isPreset: r.isPreset,
    parentPresetSlug: r.parentPresetSlug,
    permissions: withoutLegacy(perms),
    limits: r.limits,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export interface StaffInput {
  fullName: string;
  /** Null/absent: a field member who never signs in (no invitation, no seat). */
  email?: string | null;
  phone?: string | null;
  department?: string | null;
  roleIds: string[];
}

@Injectable()
export class StaffService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly notices: AccountNoticesService,
    private readonly entitlements: EntitlementsService,
  ) {}

  private async roleIdsByStaff(tx: Tx, staffIds: string[]) {
    if (staffIds.length === 0) return new Map<string, string[]>();
    const rows = await tx.select().from(staffRoleAssignments).where(inArray(staffRoleAssignments.staffId, staffIds));
    const map = new Map<string, string[]>();
    for (const r of rows) map.set(r.staffId, [...(map.get(r.staffId) ?? []), r.roleId]);
    return map;
  }

  /** Non-owners may only grant roles whose permissions they hold themselves (no privilege escalation). */
  private async assertGrantable(tx: Tx, actor: StaffPrincipal, roleIds: string[]) {
    if (roleIds.length === 0) return;
    const roles = await tx.select({ id: staffRoles.id }).from(staffRoles).where(inArray(staffRoles.id, roleIds));
    if (roles.length !== new Set(roleIds).size) throw badRequest('ROLE_NOT_FOUND', 'One or more roles do not exist');
    if (actor.isOwner) return;
    const perms = await tx.selectDistinct({ code: staffRolePermissions.permissionCode }).from(staffRolePermissions).where(inArray(staffRolePermissions.roleId, roleIds));
    const beyond = (await shownCodes(tx, actor.tenantId, perms, (p) => p.code)).map((p) => p.code).filter((c) => !actor.permissions.has(c));
    if (beyond.length) throw forbidden(`You can't grant permissions you don't have: ${beyond.join(', ')}`, 'PRIVILEGE_ESCALATION');
  }

  /**
   * Non-owners cannot act on the account of someone who may do things they may not: suspending
   * the administrators, or stripping their two-step sign-in, is a way to take a workspace over.
   */
  private async assertNotAbove(tx: Tx, actor: StaffPrincipal, staffId: string) {
    if (actor.isOwner || actor.id === staffId) return;
    const perms = await tx
      .selectDistinct({ code: staffRolePermissions.permissionCode })
      .from(staffRoleAssignments)
      .innerJoin(staffRolePermissions, eq(staffRolePermissions.roleId, staffRoleAssignments.roleId))
      .where(eq(staffRoleAssignments.staffId, staffId));
    if ((await shownCodes(tx, actor.tenantId, perms, (p) => p.code)).some((p) => !actor.permissions.has(p.code))) throw forbidden('This person has permissions you do not have. Ask the owner or an administrator.', 'PRIVILEGE_ESCALATION');
  }

  private async setRoles(tx: Tx, tenantId: string, staffId: string, roleIds: string[]) {
    await tx.delete(staffRoleAssignments).where(eq(staffRoleAssignments.staffId, staffId));
    if (roleIds.length) {
      await tx.insert(staffRoleAssignments).values([...new Set(roleIds)].map((roleId) => ({ tenantId, staffId, roleId })));
    }
  }

  async list() {
    return this.db.tx(async (tx) => {
      const rows = await tx.select().from(staffUsers).orderBy(desc(staffUsers.isOwner), asc(staffUsers.fullName));
      const roles = await this.roleIdsByStaff(tx, rows.map((r) => r.id));
      const enrolled = await tx
        .selectDistinct({ id: mfaFactors.principalId })
        .from(mfaFactors)
        .where(and(eq(mfaFactors.principalType, 'staff'), isNotNull(mfaFactors.confirmedAt)));
      const withMfa = new Set(enrolled.map((e) => e.id));
      return rows.map((r) => toStaffDto(r, roles.get(r.id) ?? [], withMfa.has(r.id)));
    });
  }

  async invite(actor: StaffPrincipal, input: StaffInput) {
    const email = input.email?.trim() || null;
    const created = await this.db.tx(async (tx) => {
      if (email) {
        await this.assertGrantable(tx, actor, input.roleIds);
        await this.entitlements.assertCanAdd(tx, actor.tenantId, 'staff');
      }
      const [s] = await tx
        .insert(staffUsers)
        .values({
          tenantId: actor.tenantId,
          email,
          fullName: input.fullName,
          phone: input.phone ?? null,
          department: input.department ?? null,
          // Field members can't sign in, so there is nothing to accept: they are active at once.
          status: email ? 'invited' : 'active',
        })
        .returning();
      if (email) await this.setRoles(tx, actor.tenantId, s.id, input.roleIds);
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, actor.tenantId));
      return { s, workspaceName: t?.name ?? 'your ISP' };
    });
    if (!created.s.email) return toStaffDto(created.s, []);
    await this.auth.createInvite({
      principalType: 'staff',
      principalId: created.s.id,
      tenantId: actor.tenantId,
      email: created.s.email,
      inviterName: actor.name,
      workspaceName: created.workspaceName,
      invitedByType: 'staff',
      invitedById: actor.id,
    });
    return toStaffDto(created.s, input.roleIds);
  }

  async resendInvite(actor: StaffPrincipal, id: string) {
    const { s, workspaceName } = await this.db.tx(async (tx) => {
      const [row] = await tx.select().from(staffUsers).where(eq(staffUsers.id, id));
      if (!row) throw notFound('Staff member', 'STAFF_NOT_FOUND');
      if (!row.email) throw conflict('STAFF_NO_EMAIL', 'Add an email address first to give this person sign-in access');
      if (row.status !== 'invited') throw conflict('STAFF_NOT_INVITED', 'This person has already accepted their invitation');
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, actor.tenantId));
      return { s: row, workspaceName: t?.name ?? 'your ISP' };
    });
    await this.auth.createInvite({
      principalType: 'staff',
      principalId: s.id,
      tenantId: actor.tenantId,
      email: s.email!,
      inviterName: actor.name,
      workspaceName,
      invitedByType: 'staff',
      invitedById: actor.id,
    });
    return { success: true };
  }

  /** A field member (no email) gets an email and roles, and an invitation to sign in. */
  async grantAccess(actor: StaffPrincipal, id: string, input: { email: string; roleIds: string[] }) {
    const { s, workspaceName } = await this.db.tx(async (tx) => {
      const [row] = await tx.select().from(staffUsers).where(eq(staffUsers.id, id)).for('update');
      if (!row) throw notFound('Staff member', 'STAFF_NOT_FOUND');
      if (row.email) throw conflict('STAFF_HAS_ACCESS', 'This person already has sign-in access');
      await this.assertGrantable(tx, actor, input.roleIds);
      await this.entitlements.assertCanAdd(tx, actor.tenantId, 'staff');
      const [taken] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(sql`lower(${staffUsers.email}) = ${input.email.toLowerCase()}`);
      if (taken) throw conflict('STAFF_EMAIL_TAKEN', 'Someone on your team already uses that email');
      const [u] = await tx.update(staffUsers).set({ email: input.email, status: 'invited' }).where(eq(staffUsers.id, id)).returning();
      await this.setRoles(tx, actor.tenantId, id, input.roleIds);
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, actor.tenantId));
      return { s: u, workspaceName: t?.name ?? 'your ISP' };
    });
    await this.auth.createInvite({
      principalType: 'staff',
      principalId: s.id,
      tenantId: actor.tenantId,
      email: input.email,
      inviterName: actor.name,
      workspaceName,
      invitedByType: 'staff',
      invitedById: actor.id,
    });
    return toStaffDto(s, input.roleIds);
  }

  async update(actor: StaffPrincipal, id: string, input: Partial<Omit<StaffInput, 'email'>>) {
    return this.db.tx(async (tx) => {
      const [s] = await tx.select().from(staffUsers).where(eq(staffUsers.id, id)).for('update');
      if (!s) throw notFound('Staff member', 'STAFF_NOT_FOUND');
      if (s.isOwner && !actor.isOwner) throw forbidden('Only the workspace owner can change the owner account', 'OWNER_PROTECTED');
      const { roleIds, ...profile } = input;
      if (roleIds) {
        if (s.isOwner) throw forbidden("The owner always keeps Super Admin; roles can't be changed", 'OWNER_PROTECTED');
        await this.assertNotAbove(tx, actor, id);
        await this.assertGrantable(tx, actor, roleIds);
        await this.setRoles(tx, actor.tenantId, id, roleIds);
      }
      const [u] = Object.keys(profile).length
        ? await tx.update(staffUsers).set(profile).where(eq(staffUsers.id, id)).returning()
        : [s];
      const roles = await this.roleIdsByStaff(tx, [id]);
      return toStaffDto(u, roles.get(id) ?? []);
    });
  }

  async setStatus(actor: StaffPrincipal, id: string, status: 'active' | 'suspended') {
    const dto = await this.db.tx(async (tx) => {
      const [s] = await tx.select().from(staffUsers).where(eq(staffUsers.id, id)).for('update');
      if (!s) throw notFound('Staff member', 'STAFF_NOT_FOUND');
      if (s.isOwner) throw forbidden("The owner account can't be suspended", 'OWNER_PROTECTED');
      if (s.id === actor.id) throw forbidden("You can't change your own status", 'SELF_ACTION');
      await this.assertNotAbove(tx, actor, s.id);
      if (status === 'active' && s.status === 'invited') throw conflict('STAFF_NOT_ACCEPTED', 'They must accept the invitation first');
      if (status === 'active' && s.status === 'suspended') await this.entitlements.assertCanAdd(tx, actor.tenantId, 'staff');
      const [u] = await tx.update(staffUsers).set({ status }).where(eq(staffUsers.id, id)).returning();
      const roles = await this.roleIdsByStaff(tx, [id]);
      return toStaffDto(u, roles.get(id) ?? []);
    });
    if (status === 'suspended') await this.sessions.revokeAllFor('staff', id, 'suspended');
    return dto;
  }

  // ---------------- Sessions & two-step ----------------

  private async staffRow(id: string) {
    const [s] = await this.db.tx((tx) => tx.select().from(staffUsers).where(eq(staffUsers.id, id)).limit(1));
    if (!s) throw notFound('Staff member', 'STAFF_NOT_FOUND');
    return s;
  }

  async sessionsOf(id: string) {
    const s = await this.staffRow(id);
    const [list, mfa] = await Promise.all([
      this.sessions.listActive('staff', s.id),
      this.mfa.status({ type: 'staff', id: s.id, tenantId: s.tenantId }),
    ]);
    return list.map((x) => ({ ...x, mfaEnrolled: mfa.enrolled }));
  }

  /** Signs a team member out everywhere (lost laptop, leaving the company). */
  async revokeSessionsOf(actor: StaffPrincipal, id: string) {
    const s = await this.staffRow(id);
    if (s.isOwner && !actor.isOwner) throw forbidden('Only the workspace owner can do this to the owner account', 'OWNER_PROTECTED');
    await this.sessions.revokeAllFor('staff', s.id, s.id === actor.id ? 'signed_out_everywhere' : 'revoked_by_admin');
    return { success: true };
  }

  async resetMfaOf(actor: StaffPrincipal, id: string) {
    const s = await this.staffRow(id);
    if (s.id === actor.id) throw forbidden('Use Account security to change your own sign-in methods', 'SELF_ACTION');
    if (s.isOwner) throw forbidden("The owner's two-step sign-in can only be reset by NetPort support", 'OWNER_PROTECTED');
    await this.db.tx((tx) => this.assertNotAbove(tx, actor, s.id));
    await this.mfa.resetFor({ type: 'staff', id: s.id, tenantId: s.tenantId });
    // They must enrol at their next sign-in, without the grace period.
    await this.db.tx((tx) => tx.update(staffUsers).set({ mfaGraceUntil: new Date() }).where(eq(staffUsers.id, s.id)));
    await this.sessions.revokeAllFor('staff', s.id, 'mfa_reset');
    void this.notices.changed({ type: 'staff', id: s.id, tenantId: s.tenantId }, 'two_step_reset');
    return { success: true };
  }

  // ---------------- Roles ----------------

  async listRoles(tenantId: string) {
    return this.db.tx(async (tx) => {
      const rows = await tx.select().from(staffRoles).orderBy(desc(staffRoles.isPreset), asc(staffRoles.name));
      const all = rows.length ? await tx.select().from(staffRolePermissions).where(inArray(staffRolePermissions.roleId, rows.map((r) => r.id))) : [];
      const perms = await shownCodes(tx, tenantId, all, (p) => p.permissionCode);
      return rows.map((r) => toRoleDto(r, perms.filter((p) => p.roleId === r.id).map((p) => p.permissionCode)));
    });
  }

  async cloneRole(actor: StaffPrincipal, sourceId: string, name: string, description?: string) {
    return this.db.tx(async (tx) => {
      const [src] = await tx.select().from(staffRoles).where(eq(staffRoles.id, sourceId));
      if (!src) throw notFound('Role', 'ROLE_NOT_FOUND');
      const [dupe] = await tx.select({ id: staffRoles.id }).from(staffRoles).where(sql`lower(${staffRoles.name}) = ${name.toLowerCase()}`);
      if (dupe) throw conflict('ROLE_NAME_TAKEN', `A role named "${name}" already exists`);
      // A right this ISP cannot see is not copied either: nobody would know that the new role has it.
      const perms = (await shownCodes(tx, actor.tenantId, await tx.select().from(staffRolePermissions).where(eq(staffRolePermissions.roleId, src.id)), (p) => p.permissionCode)).map((p) => p.permissionCode);
      const copied = withoutLegacy(perms);
      if (!actor.isOwner) {
        const beyond = copied.filter((c) => !actor.permissions.has(c));
        if (beyond.length) throw forbidden(`You can't grant permissions you don't have: ${beyond.join(', ')}`, 'PRIVILEGE_ESCALATION');
      }
      const slug = `${src.parentPresetSlug ?? src.slug}_${Math.random().toString(36).slice(2, 7)}`;
      const [r] = await tx
        .insert(staffRoles)
        .values({ tenantId: actor.tenantId, name, slug, description: description || `Custom — based on ${src.name}`, isPreset: false, parentPresetSlug: src.parentPresetSlug ?? src.slug })
        .returning();
      if (copied.length) await tx.insert(staffRolePermissions).values(copied.map((permissionCode) => ({ tenantId: actor.tenantId, roleId: r.id, permissionCode })));
      return toRoleDto(r, perms);
    });
  }

  /** Approval limits (§23). Nobody can give a role more than they can do themselves. */
  async setRoleLimits(actor: StaffPrincipal, roleId: string, limits: RoleLimits) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(staffRoles).where(eq(staffRoles.id, roleId)).for('update');
      if (!r) throw notFound('Role', 'ROLE_NOT_FOUND');
      if (r.isPreset && r.slug === 'super_admin') throw forbidden('Super Admin has no limits', 'ROLE_PROTECTED');
      if (!actor.isOwner && limits.extendDays !== undefined) {
        const own = await tx
          .select({ limits: staffRoles.limits })
          .from(staffRoleAssignments)
          .innerJoin(staffRoles, eq(staffRoles.id, staffRoleAssignments.roleId))
          .where(eq(staffRoleAssignments.staffId, actor.id));
        const mine = own.map((o) => o.limits.extendDays).filter((d) => d !== undefined);
        const myMax = mine.includes(null) ? null : mine.length ? Math.max(...(mine as number[])) : 1;
        if (myMax !== null && (limits.extendDays === null || limits.extendDays > myMax)) {
          throw forbidden(`You can't allow more than you can give yourself (${myMax} days)`, 'PRIVILEGE_ESCALATION');
        }
      }
      const [u] = await tx.update(staffRoles).set({ limits: { ...r.limits, ...limits } }).where(eq(staffRoles.id, roleId)).returning();
      const perms = await shownCodes(tx, actor.tenantId, await tx.select().from(staffRolePermissions).where(eq(staffRolePermissions.roleId, roleId)), (p) => p.permissionCode);
      return toRoleDto(u, perms.map((p) => p.permissionCode));
    });
  }

  async setRolePermissions(actor: StaffPrincipal, roleId: string, codes: string[]) {
    return this.db.tx(async (tx) => {
      const taxHidden = !(await taxOpen(tx, actor.tenantId));
      const unknown = codes.filter((c) => !(PERMISSION_CODES as readonly string[]).includes(c) || (taxHidden && isTaxCode(c)));
      if (unknown.length) throw badRequest('UNKNOWN_PERMISSION', `Unknown permission: ${unknown.join(', ')}`);
      const [r] = await tx.select().from(staffRoles).where(eq(staffRoles.id, roleId)).for('update');
      if (!r) throw notFound('Role', 'ROLE_NOT_FOUND');
      if (r.isPreset && r.slug === 'super_admin') throw forbidden('Super Admin always has every permission', 'ROLE_PROTECTED');
      const held = (await tx.select({ code: staffRolePermissions.permissionCode }).from(staffRolePermissions).where(eq(staffRolePermissions.roleId, roleId))).map((p) => p.code);
      // What the editor could not see stays as it was.
      const unseen = taxHidden ? held.filter(isTaxCode) : [];
      if (!actor.isOwner) {
        const beyond = withoutLegacy([...codes, ...held]).filter((c) => !unseen.includes(c) && !actor.permissions.has(c));
        if (beyond.length) throw forbidden(`You can't grant permissions you don't have: ${beyond.join(', ')}`, 'PRIVILEGE_ESCALATION');
      }
      await tx.delete(staffRolePermissions).where(eq(staffRolePermissions.roleId, roleId));
      const unique = [...new Set(codes)];
      const saved = [...unique, ...unseen];
      if (saved.length) await tx.insert(staffRolePermissions).values(saved.map((permissionCode) => ({ tenantId: actor.tenantId, roleId, permissionCode })));
      const [u] = await tx.update(staffRoles).set({ updatedAt: new Date() }).where(eq(staffRoles.id, roleId)).returning();
      return toRoleDto(u, unique);
    });
  }

  async deleteRole(roleId: string) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(staffRoles).where(eq(staffRoles.id, roleId));
      if (!r) throw notFound('Role', 'ROLE_NOT_FOUND');
      if (r.isPreset) throw badRequest('ROLE_PROTECTED', "Preset roles can't be deleted. Clone and edit instead.");
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(staffRoleAssignments).where(eq(staffRoleAssignments.roleId, roleId));
      if (n > 0) throw conflict('ROLE_IN_USE', `Reassign the ${n} staff member(s) using this role first`);
      await tx.delete(staffRoles).where(eq(staffRoles.id, roleId));
      return { success: true };
    });
  }

  async permissionCatalogue(tenantId: string) {
    return this.db.tx(async (tx) => shownCodes(tx, tenantId, await tx.select().from(permissions).orderBy(asc(permissions.module), asc(permissions.code)), (p) => p.code));
  }

  // ---------------- Audit ----------------

  async audit(q: { page: number; limit: number; actorId?: string; action?: string; targetType?: string; from?: string; to?: string }) {
    return this.db.tx(async (tx) => {
      const tenantId = currentStore()?.tenantId;
      const where = and(
        // RLS already limits the rows; naming the ISP lets Postgres use the index on this shared table.
        tenantId ? eq(auditLogs.tenantId, tenantId) : undefined,
        q.actorId ? eq(auditLogs.actorId, q.actorId) : undefined,
        q.action ? sql`${auditLogs.action} like ${`${q.action}%`}` : undefined,
        q.targetType ? eq(auditLogs.targetType, q.targetType) : undefined,
        // Range on created_at uses audit_logs_tenant_idx (tenant_id, created_at).
        q.from ? gte(auditLogs.createdAt, new Date(q.from)) : undefined,
        q.to ? lt(auditLogs.createdAt, new Date(q.to)) : undefined,
      );
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(auditLogs).where(where);
      const rows = await tx.select().from(auditLogs).where(where).orderBy(desc(auditLogs.createdAt)).limit(q.limit).offset(offsetOf(q));
      return paged(
        rows.map((a) => ({
          id: a.id,
          ispId: a.tenantId,
          actorId: a.actorId,
          actorType: a.actorType,
          actorName: a.actorName,
          action: a.action,
          targetType: a.targetType,
          targetId: a.targetId ?? '',
          metadata: a.metadata ?? undefined,
          ip: a.ip,
          createdAt: a.createdAt.toISOString(),
        })),
        total,
        q,
      );
    });
  }
}
