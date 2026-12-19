import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { customers, nasDevices, plans, serviceAccounts, subscriptions } from '../database/schema';
import { AuditService } from '../audit/audit.service';
import { AccessQueueService } from './access-queue.service';
import { RouterAdapterFactory, restTargetOf } from './adapters';
import { planReconcile, type DesiredAccount } from './reconcile-plan';

/** Same guard as automatic suspensions: never cut off more than this share in one pass. */
const BLAST_RADIUS_RATIO = 0.2;
const BLAST_RADIUS_MIN = 10;
const SLOT_MS = 30 * 60_000;
const ONLINE_WITHIN_MS = 15 * 60_000;

export interface ReconcileResult {
  nasId: string;
  queued: { suspend: number; restore: number; set_profile: number };
  missing: number;
  unknown: number;
  suspensionsPaused?: boolean;
  error?: string;
}

/**
 * Desired-state reconciler for API-mode routers (MASTER_PLAN §1.2): reads the router's secrets
 * and queues the commands that bring it back in line with NetPort. It never decides who is
 * entitled (billing does) and never deletes or creates secrets.
 */
@Injectable()
export class ReconcilerService {
  private readonly logger = new Logger(ReconcilerService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly adapters: RouterAdapterFactory,
    private readonly access: AccessQueueService,
    private readonly audit: AuditService,
  ) {}

  /** Scheduled pass over every API-mode router that reported in recently. */
  async reconcileAll(): Promise<ReconcileResult[]> {
    const targets = await this.db.asSystem((tx) =>
      tx
        .select({ id: nasDevices.id, tenantId: nasDevices.tenantId })
        .from(nasDevices)
        .where(and(eq(nasDevices.mode, 'api'), gt(nasDevices.lastSeenAt, new Date(Date.now() - ONLINE_WITHIN_MS)))),
    );
    const out: ReconcileResult[] = [];
    for (const t of targets) out.push(await this.reconcile(t.tenantId, t.id));
    return out;
  }

  async reconcile(tenantId: string, nasId: string, now = new Date()): Promise<ReconcileResult> {
    const result: ReconcileResult = { nasId, queued: { suspend: 0, restore: 0, set_profile: 0 }, missing: 0, unknown: 0 };
    const loaded = await this.db.withTenant(tenantId, async (tx) => {
      const [nas] = await tx.select().from(nasDevices).where(eq(nasDevices.id, nasId));
      if (!nas || nas.mode !== 'api') return null;
      const rows = await tx
        .select({ sa: serviceAccounts, customerStatus: customers.status, subStatus: subscriptions.status, profile: plans.serviceProfile })
        .from(serviceAccounts)
        .innerJoin(customers, eq(customers.id, serviceAccounts.customerId))
        .leftJoin(subscriptions, eq(subscriptions.customerId, serviceAccounts.customerId))
        .leftJoin(plans, eq(plans.id, subscriptions.planId))
        .where(eq(serviceAccounts.nasId, nasId));
      const desired: DesiredAccount[] = rows.map((r) => ({
        serviceAccountId: r.sa.id,
        customerId: r.sa.customerId,
        type: r.sa.type,
        username: r.sa.username,
        entitled: r.customerStatus === 'active' && r.subStatus === 'active',
        profile: r.profile ?? null,
      }));
      return { nas, desired };
    });
    if (!loaded) return result;

    let actual;
    try {
      actual = await this.adapters
        .core(restTargetOf(loaded.nas))
        .listAccounts();
    } catch (err) {
      result.error = (err as Error).message.slice(0, 300);
      this.logger.warn({ nasId, err: result.error }, 'Reconcile skipped: router unreachable');
      return result;
    }

    const plan = planReconcile(loaded.desired, actual);
    result.missing = plan.missing.length;
    result.unknown = plan.unknown.length;
    let actions = plan.actions;
    const suspensions = actions.filter((a) => a.kind === 'suspend').length;
    if (suspensions > BLAST_RADIUS_MIN && suspensions > loaded.desired.length * BLAST_RADIUS_RATIO) {
      actions = actions.filter((a) => a.kind !== 'suspend');
      result.suspensionsPaused = true;
      await this.audit.record({ action: 'access.reconcile_suspensions_paused', targetType: 'nas_device', targetId: nasId, tenantId, scope: 'tenant', metadata: { suspensions, accounts: loaded.desired.length } });
    }

    const slot = Math.floor(now.getTime() / SLOT_MS);
    await this.db.withTenant(tenantId, async (tx) => {
      for (const a of actions) {
        await this.access.queueCommand(tx, {
          tenantId,
          customerId: a.account.customerId,
          targetType: 'service_account',
          targetId: a.account.serviceAccountId,
          action: a.kind,
          idempotencyKey: `reconcile:${a.kind}:${a.account.serviceAccountId}:${slot}`,
          requestedByType: 'system',
        });
        result.queued[a.kind]++;
      }
    });
    if (actions.length || plan.missing.length) this.logger.log(result, 'Router reconciled');
    return result;
  }
}
