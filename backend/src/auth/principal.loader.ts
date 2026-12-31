import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, platformUsers, resellers, sessions, staffRoleAssignments, staffRolePermissions, staffUsers, supportAccessGrants, tenants, type TenantStatus } from '../database/schema';
import type { Principal } from '../common/principal';
import { unauthorized, forbidden } from '../common/errors';
import { supportPermissions } from '../support-access/support-access.rules';
import type { AccessClaims } from './tokens';
import { withImpliedPermissions } from '../common/permissions';

/** Resolves a verified access token into a live principal, re-checking status and revocation in the DB. */
@Injectable()
export class PrincipalLoader {
  constructor(private readonly db: DatabaseService) {}

  /** NetPort support on a grant: the grant must be open for this ISP at this very moment. */
  private async loadSupport(claims: AccessClaims, sessionId: string, grantId: string, tenantStatus: TenantStatus): Promise<Principal> {
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({ g: supportAccessGrants, u: platformUsers })
        .from(supportAccessGrants)
        .innerJoin(platformUsers, eq(platformUsers.id, claims.sub))
        .where(and(eq(supportAccessGrants.id, grantId), eq(supportAccessGrants.tenantId, claims.tid!))),
    );
    if (!row || row.u.status !== 'active' || row.g.status !== 'active' || !row.g.expiresAt || row.g.expiresAt <= new Date()) {
      throw unauthorized('Support access has ended', 'SUPPORT_ACCESS_ENDED');
    }
    return {
      type: 'staff',
      id: row.u.id,
      sessionId,
      tenantId: claims.tid!,
      email: row.u.email,
      name: row.u.fullName,
      isOwner: false,
      permissions: supportPermissions(row.g.level),
      stepUpAt: null,
      tenantStatus,
      support: { grantId: row.g.id, level: row.g.level, expiresAt: row.g.expiresAt },
    };
  }

  private async liveSession(tx: Tx, claims: AccessClaims) {
    const [s] = await tx
      .select({ id: sessions.id, revokedAt: sessions.revokedAt, expiresAt: sessions.expiresAt, stepUpAt: sessions.stepUpAt, supportGrantId: sessions.supportGrantId, lastUsedAt: sessions.lastUsedAt })
      .from(sessions)
      .where(and(eq(sessions.id, claims.sid), eq(sessions.principalId, claims.sub)))
      .limit(1);
    if (!s || s.revokedAt || s.expiresAt < new Date()) throw unauthorized('Session revoked', 'SESSION_REVOKED');
    return s;
  }

  async load(claims: AccessClaims): Promise<Principal> {
    const firstUse = { yes: false };
    const principal = await this.loadPrincipal(claims, firstUse);
    // Shows that the renewed session reached its holder (SessionService.refresh relies on it). Once per session,
    // in its own transaction so that no lock is held while the principal is read.
    if (firstUse.yes) {
      await this.db.asSystem((tx) => tx.update(sessions).set({ lastUsedAt: sql`now()` }).where(and(eq(sessions.id, claims.sid), isNull(sessions.lastUsedAt))));
    }
    return principal;
  }

  private async loadPrincipal(claims: AccessClaims, firstUse: { yes: boolean }): Promise<Principal> {
    if (claims.typ === 'platform_owner') {
      const s = await this.db.asSystem((tx) => this.liveSession(tx, claims));
      firstUse.yes = !s.lastUsedAt;
      const [u] = await this.db.asSystem((tx) =>
        tx.select().from(platformUsers).where(eq(platformUsers.id, claims.sub)).limit(1),
      );
      if (!u || u.status !== 'active') throw unauthorized('Account disabled', 'ACCOUNT_DISABLED');
      return { type: 'platform_owner', id: u.id, sessionId: s.id, email: u.email, name: u.fullName, role: u.role, stepUpAt: s.stepUpAt };
    }

    // Runs on every signed-in request, so it is one transaction, inside the ISP's own scope.
    const tenantId = claims.tid!;
    const loaded = await this.db.withTenant(tenantId, async (tx): Promise<Principal | { supportGrantId: string; sessionId: string; tenantStatus: TenantStatus }> => {
      const s = await this.liveSession(tx, claims);
      firstUse.yes = !s.lastUsedAt;
      const [tenant] = await tx
        .select({ status: tenants.status, deletedAt: tenants.deletedAt })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (!tenant || tenant.deletedAt || tenant.status === 'cancelled') {
        throw forbidden('This ISP workspace is not available', 'TENANT_UNAVAILABLE');
      }

      if (claims.typ === 'staff' && s.supportGrantId) return { supportGrantId: s.supportGrantId, sessionId: s.id, tenantStatus: tenant.status };

      if (claims.typ === 'staff') {
        const [u] = await tx
          .select()
          .from(staffUsers)
          .where(and(eq(staffUsers.id, claims.sub), eq(staffUsers.tenantId, tenantId)))
          .limit(1);
        if (!u || u.status !== 'active') throw unauthorized('Account disabled', 'ACCOUNT_DISABLED');
        const rows = await tx
          .selectDistinct({ code: staffRolePermissions.permissionCode })
          .from(staffRoleAssignments)
          .innerJoin(staffRolePermissions, eq(staffRolePermissions.roleId, staffRoleAssignments.roleId))
          .where(eq(staffRoleAssignments.staffId, u.id));
        await tx
          .update(staffUsers)
          .set({ lastSeenAt: sql`now()` })
          .where(and(eq(staffUsers.id, u.id), sql`(${staffUsers.lastSeenAt} is null or ${staffUsers.lastSeenAt} < now() - interval '5 minutes')`));
        return {
          type: 'staff',
          id: u.id,
          sessionId: s.id,
          tenantId,
          email: u.email ?? '',
          name: u.fullName,
          isOwner: u.isOwner,
          permissions: withImpliedPermissions(rows.map((r) => r.code)),
          stepUpAt: s.stepUpAt,
          tenantStatus: tenant.status,
        };
      }

      // Subscribers and resellers hard-blocked when ISP SaaS is suspended / purge scheduled.
      if (tenant.status === 'suspended' || tenant.status === 'purge_scheduled') {
        throw forbidden(
          'This ISP has paused service. Contact your provider — their NetPort workspace is suspended for unpaid platform fees.',
          'TENANT_SUSPENDED',
        );
      }

      if (claims.typ === 'reseller') {
        const [r] = await tx
          .select({ id: resellers.id, name: resellers.name, phone: resellers.phone, status: resellers.status })
          .from(resellers)
          .where(and(eq(resellers.id, claims.sub), eq(resellers.tenantId, tenantId)))
          .limit(1);
        if (!r || r.status !== 'active') throw unauthorized('Account disabled', 'ACCOUNT_DISABLED');
        return { type: 'reseller', id: r.id, sessionId: s.id, tenantId, name: r.name, phone: r.phone, tenantStatus: tenant.status };
      }

      const [c] = await tx
        .select()
        .from(customers)
        .where(and(eq(customers.id, claims.sub), eq(customers.tenantId, tenantId), isNull(customers.deletedAt)))
        .limit(1);
      if (!c) throw unauthorized('Account not found', 'ACCOUNT_DISABLED');
      return {
        type: 'subscriber',
        id: c.id,
        sessionId: s.id,
        tenantId,
        name: c.fullName,
        accountNumber: c.accountNumber,
        mustChangePassword: c.mustChangePassword,
        tenantStatus: tenant.status,
      };
    });
    return 'supportGrantId' in loaded ? this.loadSupport(claims, loaded.sessionId, loaded.supportGrantId, loaded.tenantStatus) : loaded;
  }
}
