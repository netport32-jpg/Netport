import { assertPlatformRole } from '../platform/platform-roles';
import type { PlatformRole } from '../database/schema';
import { CanActivate, ExecutionContext, Injectable, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ANY_PERMISSIONS, IS_PUBLIC, PERMISSIONS, PLATFORM_ROLES, PRINCIPALS, STEP_UP } from '../common/decorators';
import { assertStepUp } from '../common/step-up';
import { currentStore } from '../common/context';
import { forbidden, unauthorized } from '../common/errors';
import { hasAllPermissions } from '../common/permissions';
import type { Principal, PrincipalType } from '../common/principal';
import { PAY_ONLY_MESSAGE, payOnlyMay } from './pay-only.rules';
import { PrincipalLoader } from './principal.loader';
import { supportMay } from '../support-access/support-access.rules';
import { verifyAccessToken } from './tokens';

/**
 * Staff paths still allowed when the ISP SaaS workspace is suspended / purge_scheduled.
 * The data download too: the Terms let an ISP take its data at any time.
 * Everything else returns TENANT_SUSPENDED so the admin UI can redirect to Billing.
 */
const SUSPENDED_STAFF_PATH =
  /^\/((saas-billing|auth)(\/|$)|workspace\/export\.zip$)/i;

/**
 * Global guard. Deny by default:
 *  - @Public() routes skip authentication.
 *  - otherwise the route must declare @Principals(...) or @RequirePermissions(...).
 *  - @RequirePermissions is AND: staff must hold every listed code.
 *  - Customers suspended for not paying: only the routes in pay-only.rules.ts.
 *  - Suspended ISP tenants: staff limited to saas-billing + auth; subscribers blocked in PrincipalLoader.
 * On success the principal and its tenant are bound to the request context, so every
 * DB transaction in the request runs with `app.tenant_id` from the token (never from headers).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly loader: PrincipalLoader,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const required = this.reflector.getAllAndOverride<string[] | undefined>(PERMISSIONS, targets);
    const declared = this.reflector.getAllAndOverride<PrincipalType[] | undefined>(PRINCIPALS, targets);
    const allowed = declared ?? (required ? (['staff'] as PrincipalType[]) : undefined);
    if (!allowed || allowed.length === 0) throw forbidden('No access policy declared for this route', 'NO_POLICY');

    const req = ctx.switchToHttp().getRequest<Request & { principal?: Principal }>();
    const header = req.header('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) throw unauthorized();

    const claims = verifyAccessToken(token);
    if (!allowed.includes(claims.typ)) {
      throw forbidden('This area is not available for your account type', 'WRONG_PRINCIPAL');
    }
    const principal = await this.loader.load(claims);
    const path = (req.path || req.url?.split('?')[0] || '').replace(/^\/api(?=\/)/i, '');
    const support = principal.type === 'staff' ? principal.support : undefined;
    if (support && !supportMay(support.level, req.method, path)) {
      throw forbidden(support.level === 'view' ? 'Support access is view-only' : 'Support access does not cover this', 'SUPPORT_NOT_ALLOWED');
    }

    if (required && required.length > 0) {
      if (principal.type !== 'staff' || !hasAllPermissions(principal.permissions, required)) {
        const missing = principal.type === 'staff' ? required.filter((c) => !principal.permissions.has(c)) : required;
        // The same words as for an address that does not exist.
        if (principal.type === 'staff' && (await this.loader.isHidden(missing, principal.tenantId))) throw new NotFoundException(`Cannot ${req.method} ${req.url}`);
        throw forbidden(`Missing permission: ${missing.join(', ')}`, 'MISSING_PERMISSION');
      }
    }
    const anyOf = this.reflector.getAllAndOverride<string[] | undefined>(ANY_PERMISSIONS, targets);
    if (anyOf && anyOf.length > 0) {
      if (principal.type !== 'staff' || !anyOf.some((c) => principal.permissions.has(c))) {
        throw forbidden(`Needs one of: ${anyOf.join(', ')}`, 'MISSING_PERMISSION');
      }
    }

    // Support may still look at a suspended workspace: that is often why they were asked.
    if (principal.type === 'staff' && !support) {
      const locked = principal.tenantStatus === 'suspended' || principal.tenantStatus === 'purge_scheduled';
      if (locked) {
        // Closed by its owner: still theirs to read and download, no longer to change.
        const read = principal.tenantClosed && (req.method === 'GET' || req.method === 'HEAD');
        if (!read && !SUSPENDED_STAFF_PATH.test(path)) {
          if (principal.tenantClosed) throw forbidden('This account is closed. You can read and download your data, but not change it.', 'TENANT_CLOSED');
          throw forbidden(
            'Your NetPort workspace is suspended for unpaid SaaS fees. Open Billing to pay and restore access.',
            'TENANT_SUSPENDED',
          );
        }
      }
    }

    // NetPort's own team: routes only for the platform are limited by role (least privilege).
    if (principal.type === 'platform_owner' && allowed.length === 1 && allowed[0] === 'platform_owner') {
      assertPlatformRole(principal.role, req.method, this.reflector.getAllAndOverride<PlatformRole[] | undefined>(PLATFORM_ROLES, targets));
    }

    if (this.reflector.getAllAndOverride<boolean>(STEP_UP, targets)) assertStepUp(principal);

    if (principal.type === 'subscriber' && principal.mustChangePassword) {
      if (!/^\/auth(\/|$)/i.test(path)) throw forbidden('Choose a new password to continue', 'PASSWORD_CHANGE_REQUIRED');
    }
    if (principal.type === 'subscriber' && principal.payOnly && !payOnlyMay(req.method, path)) throw forbidden(PAY_ONLY_MESSAGE, 'PAY_ONLY');

    req.principal = principal;
    const store = currentStore();
    if (store) {
      store.principal = principal;
      if (principal.type === 'platform_owner') {
        store.bypassRls = true;
        store.tenantId = undefined;
      } else {
        store.tenantId = principal.tenantId;
        store.bypassRls = false;
      }
    }
    return true;
  }
}
