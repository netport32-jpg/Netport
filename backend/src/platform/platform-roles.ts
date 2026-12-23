import type { PlatformRole } from '../database/schema';
import { forbidden } from '../common/errors';

/**
 * NetPort's own team (least privilege). Owners can do everything. Everyone else can look at
 * everything in the platform console (GET), and can change only what a route lists for their
 * role with @PlatformRoles(...). A new write route is therefore owner-only until someone decides.
 * A route can also limit reading with @PlatformRoles(...) (e.g. full data exports).
 */
export const PLATFORM_ROLE_LABEL: Record<PlatformRole, string> = {
  owner: 'Owner',
  finance: 'Finance',
  support: 'Support',
  viewer: 'Read-only',
};

export const PLATFORM_ROLE_SUMMARY: Record<PlatformRole, string> = {
  owner: 'Everything, including the team, prices, SMS providers and deleting ISPs.',
  finance: 'Invoices, payments, custom pricing, SMS and AI credit grants. Cannot suspend or delete ISPs.',
  support: 'Support visits (when the ISP allows), grace extensions, status page posts. No money.',
  viewer: 'Sees dashboards, ISPs and reports. Changes nothing.',
};

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);

export function assertPlatformRole(role: PlatformRole, method: string, allowed: PlatformRole[] | undefined): void {
  if (role === 'owner') return;
  if (allowed) {
    if (allowed.includes(role)) return;
  } else if (READ.has(method.toUpperCase())) {
    return;
  }
  throw forbidden(`Your NetPort role (${PLATFORM_ROLE_LABEL[role]}) can't do this. Ask an owner.`, 'PLATFORM_ROLE');
}
