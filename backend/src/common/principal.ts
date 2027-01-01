import type { PlatformRole, PrincipalType } from '../database/schema';

export type { PrincipalType };

export interface PlatformOwnerPrincipal {
  type: 'platform_owner';
  id: string;
  sessionId: string;
  email: string;
  name: string;
  /** NetPort team role: owner, finance, support or viewer. */
  role: PlatformRole;
  /** Last time this session re-entered a second factor (§7.3 step-up). */
  stepUpAt: Date | null;
}

export interface StaffPrincipal {
  type: 'staff';
  id: string;
  sessionId: string;
  tenantId: string;
  email: string;
  name: string;
  isOwner: boolean;
  permissions: ReadonlySet<string>;
  stepUpAt: Date | null;
  /** SaaS lifecycle status of the ISP workspace. */
  tenantStatus: import('../database/schema').TenantStatus;
  /** The owner closed the account: everything can be read, nothing changed. */
  tenantClosed?: boolean;
  /**
   * Set when this is NetPort support on a time-boxed grant, not a member of staff. `id` is then a
   * platform user, so it must never be stored as a staff id: AuthGuard allows only listed writes.
   */
  support?: { grantId: string; level: import('../database/schema').SupportAccessLevel; expiresAt: Date };
}

export interface SubscriberPrincipal {
  type: 'subscriber';
  id: string;
  sessionId: string;
  tenantId: string;
  name: string;
  accountNumber: string;
  /** Signed in with a temporary password from staff: only /auth is open until they change it. */
  mustChangePassword: boolean;
  /** Suspended for not paying: only the routes in auth/pay-only.rules.ts are open. */
  payOnly?: boolean;
  tenantStatus: import('../database/schema').TenantStatus;
}

/** A shop or agent selling the ISP's vouchers (MASTER_PLAN §5.5); sees only their own data. */
export interface ResellerPrincipal {
  type: 'reseller';
  id: string;
  sessionId: string;
  tenantId: string;
  name: string;
  phone: string;
  tenantStatus: import('../database/schema').TenantStatus;
}

export type Principal = PlatformOwnerPrincipal | StaffPrincipal | SubscriberPrincipal | ResellerPrincipal;

export function actorOf(p: Principal | undefined): {
  actorType: 'staff' | 'customer' | 'platform_owner' | 'reseller' | 'system';
  actorId: string | null;
  actorName: string;
} {
  if (!p) return { actorType: 'system', actorId: null, actorName: 'System' };
  if (p.type === 'subscriber') return { actorType: 'customer', actorId: p.id, actorName: p.name };
  if (p.type === 'staff' && p.support) return { actorType: 'platform_owner', actorId: p.id, actorName: `${p.name} (NetPort support)` };
  return { actorType: p.type, actorId: p.id, actorName: p.name };
}
