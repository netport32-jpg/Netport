import type { PlatformRole } from '../database/schema';
import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Principal, PlatformOwnerPrincipal, PrincipalType, StaffPrincipal, SubscriberPrincipal, ResellerPrincipal } from './principal';
import { forbidden, unauthorized } from './errors';
import type { PermissionCode } from './permissions';

export const IS_PUBLIC = 'np:public';
export const PRINCIPALS = 'np:principals';
export const PERMISSIONS = 'np:permissions';
export const ANY_PERMISSIONS = 'np:any-permissions';
export const AUDIT = 'np:audit';
export const STEP_UP = 'np:step-up';

/** No authentication. Tenant (if needed) is resolved from x-tenant-slug / Host for branding & subscriber login only. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Which principal types may call the route. Routes without @Public or @Principals are denied. */
export const Principals = (...types: PrincipalType[]) => SetMetadata(PRINCIPALS, types);
export const PLATFORM_ROLES = 'np:platform-roles';
/** NetPort team roles (besides owners) allowed on this platform route; see platform/platform-roles.ts. */
export const PlatformRoles = (...roles: Exclude<PlatformRole, 'owner'>[]) => SetMetadata(PLATFORM_ROLES, roles);

/** Staff must hold ALL listed permissions (AND). Implies @Principals('staff') unless set otherwise. */
export const RequirePermissions = (...codes: PermissionCode[]) => SetMetadata(PERMISSIONS, codes);

/**
 * Staff must hold AT LEAST ONE of the listed permissions (OR), e.g. outages are visible to the
 * network team and to front-line agents answering calls. Implies @Principals('staff').
 */
export const RequireAnyPermission = (...codes: PermissionCode[]) =>
  applyDecorators(SetMetadata(ANY_PERMISSIONS, codes), SetMetadata(PRINCIPALS, ['staff']));

/** Sensitive action: the session must have re-entered its second factor in the last 5 minutes (§7.3). */
export const RequireStepUp = () => SetMetadata(STEP_UP, true);

export interface AuditMeta {
  action: string;
  targetType: string;
  /** Route param holding the target id (default "id"). */
  idParam?: string;
}
/** Write an audit log row after a successful call. */
export const Audit = (action: string, targetType: string, idParam = 'id') =>
  SetMetadata(AUDIT, { action, targetType, idParam } satisfies AuditMeta);

function principalFrom(ctx: ExecutionContext): Principal | undefined {
  return ctx.switchToHttp().getRequest<{ principal?: Principal }>().principal;
}

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const p = principalFrom(ctx);
  if (!p) throw unauthorized();
  return p;
});

export const CurrentStaff = createParamDecorator((_: unknown, ctx: ExecutionContext): StaffPrincipal => {
  const p = principalFrom(ctx);
  if (!p) throw unauthorized();
  if (p.type !== 'staff') throw forbidden();
  return p;
});

export const CurrentSubscriber = createParamDecorator((_: unknown, ctx: ExecutionContext): SubscriberPrincipal => {
  const p = principalFrom(ctx);
  if (!p) throw unauthorized();
  if (p.type !== 'subscriber') throw forbidden();
  return p;
});

export const CurrentOwner = createParamDecorator((_: unknown, ctx: ExecutionContext): PlatformOwnerPrincipal => {
  const p = principalFrom(ctx);
  if (!p) throw unauthorized();
  if (p.type !== 'platform_owner') throw forbidden();
  return p;
});

export const CurrentReseller = createParamDecorator((_: unknown, ctx: ExecutionContext): ResellerPrincipal => {
  const p = principalFrom(ctx);
  if (!p) throw unauthorized();
  if (p.type !== 'reseller') throw forbidden();
  return p;
});
