import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { AUDIT, type AuditMeta } from '../common/decorators';
import type { Principal } from '../common/principal';
import { viewedArea } from '../support-access/support-access.rules';
import { AuditService } from './audit.service';

/** Writes an audit row after any handler decorated with @Audit() completes successfully. */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  /** Already logged in this support session, so a refreshed page is one line, not fifty. */
  private readonly seen = new Map<string, Set<string>>();

  private noteSupportView(req: Request & { principal?: Principal }) {
    const p = req.principal;
    if (p?.type !== 'staff' || !p.support || req.method !== 'GET') return;
    const v = viewedArea(req.path);
    const key = `${v.area}:${v.id ?? ''}`;
    let seen = this.seen.get(p.sessionId);
    if (!seen) {
      if (this.seen.size > 500) this.seen.clear();
      this.seen.set(p.sessionId, (seen = new Set()));
    }
    if (seen.has(key)) return;
    seen.add(key);
    void this.audit.record({ action: 'support_access.view', targetType: v.area, targetId: v.id, metadata: { grantId: p.support.grantId } });
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const meta = this.reflector.get<AuditMeta | undefined>(AUDIT, ctx.getHandler());
    if (ctx.getType() === 'http') this.noteSupportView(ctx.switchToHttp().getRequest());
    if (!meta) return next.handle();
    const req = ctx.switchToHttp().getRequest<Request>();
    return next.handle().pipe(
      tap((result) => {
        const param = req.params?.[meta.idParam ?? 'id'];
        const fromParams = Array.isArray(param) ? param[0] : param;
        const fromResult =
          result && typeof result === 'object' && 'id' in result ? String((result as { id: unknown }).id) : undefined;
        void this.audit.record({
          action: meta.action,
          targetType: meta.targetType,
          targetId: fromParams ?? fromResult ?? null,
          metadata: { method: req.method, path: req.route ? (req.route as { path: string }).path : req.path },
        });
      }),
    );
  }
}
