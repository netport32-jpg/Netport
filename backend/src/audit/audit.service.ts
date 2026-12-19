import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { auditLogs } from '../database/schema';
import { currentStore } from '../common/context';
import { actorOf } from '../common/principal';
import { AlertsService } from '../alerts/alerts.service';

export interface AuditEntry {
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  /** Defaults to the current principal's tenant. */
  tenantId?: string | null;
  scope?: 'tenant' | 'platform';
}

const SECRET_KEYS = /pass(word)?|secret|token|passkey|consumer|pin|otp|code$/i;

function scrub(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) out[k] = SECRET_KEYS.test(k) ? '[redacted]' : v;
  return out;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly alerts: AlertsService,
  ) {}

  async record(entry: AuditEntry): Promise<void> {
    const store = currentStore();
    const principal = store?.principal;
    const actor = actorOf(principal);
    const tenantId =
      entry.tenantId !== undefined ? entry.tenantId : principal && principal.type !== 'platform_owner' ? principal.tenantId : null;
    const scope = entry.scope ?? (principal?.type === 'platform_owner' ? 'platform' : 'tenant');
    const row = {
      tenantId,
      scope,
      actorType: actor.actorType,
      actorId: actor.actorId,
      actorName: actor.actorName,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId ?? null,
      metadata: scrub(entry.metadata),
      ip: store?.ip ?? null,
      requestId: store?.requestId ?? null,
    };
    try {
      if (tenantId && !store?.bypassRls) await this.db.withTenant(tenantId, (tx) => tx.insert(auditLogs).values(row));
      else await this.db.asSystem((tx) => tx.insert(auditLogs).values(row));
    } catch (err) {
      this.logger.error({ err, action: entry.action }, 'Failed to write audit log');
    }
    if (entry.action.startsWith('security.')) {
      void this.alerts.noteSecurityEvent(entry.action, tenantId).catch((err) =>
        this.logger.warn({ err }, 'Security burst alert failed'),
      );
    }
  }
}
