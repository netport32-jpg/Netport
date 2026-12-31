import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { accessCommands, customers, nasDevices, plans, serviceAccounts, subscriptions } from '../database/schema';
import { AuditService } from '../audit/audit.service';
import { QUEUES, QueueService } from '../queues/queue.service';
import { AccessQueueService } from './access-queue.service';
import { RouterAdapterFactory, restTargetOf } from './adapters';
import { planReconcile, type DesiredAccount } from './reconcile-plan';

/** Same guard as automatic suspensions: never cut off more than this share in one pass. */
const BLAST_RADIUS_RATIO = 0.2;
const BLAST_RADIUS_MIN = 10;
const SLOT_MS = 30 * 60_000;
const ONLINE_WITHIN_MS = 15 * 60_000;
/** Paid customers put right per router and per pass: a router that comes back is not flooded. */
export const PAID_CHECK_PER_ROUTER = 50;
const PAID_CHECK_TOTAL = 1_000;
/** Tried at every pass for about three hours, then once an hour while the customer is still paid. */
const EAGER_ATTEMPTS = 40;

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
    private readonly queue: QueueService,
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

  /**
   * Every 5 minutes, for every kind of router: customers with paid time left whose reconnection (or
   * new speed) was given up, or who are still switched off by the system, are ordered again. An
   * account staff switched off by itself stays off, and an order made since then wins.
   */
  async checkPaidAccess(now = new Date()): Promise<{ queued: number }> {
    const paid = sql`cu.status = 'active' and cu.deleted_at is null and s.status = 'active' and s.expires_at > ${now} and t.deleted_at is null`;
    const joins = sql`join customers cu on cu.id = sa.customer_id join subscriptions s on s.customer_id = sa.customer_id join tenants t on t.id = sa.tenant_id`;
    const [failed, off] = await this.db.asSystem(async (tx) => [
      (
        await tx.execute<{ id: string }>(sql`
          select id from (
            select c.id, c.updated_at, row_number() over (partition by sa.nas_id order by c.updated_at) as n
            from access_commands c join service_accounts sa on sa.id = c.target_id and sa.tenant_id = c.tenant_id ${joins}
            where c.status = 'failed' and c.action in ('restore', 'set_profile') and c.target_type = 'service_account' and ${paid}
              and c.updated_at < ${now}::timestamptz - case when c.attempts < ${EAGER_ATTEMPTS} then interval '4 minutes' else interval '1 hour' end
              and not exists (
                select 1 from access_commands l where l.tenant_id = c.tenant_id and l.target_type = c.target_type and l.target_id = c.target_id
                  and l.created_at > c.created_at and (l.action = 'set_profile') = (c.action = 'set_profile') and l.action in ('suspend', 'restore', 'set_profile'))
          ) x where n <= ${PAID_CHECK_PER_ROUTER} order by updated_at limit ${PAID_CHECK_TOTAL}`)
      ).rows,
      (
        await tx.execute<{ id: string; tenant_id: string; customer_id: string }>(sql`
          select id, tenant_id, customer_id from (
            select sa.id, sa.tenant_id, sa.customer_id, row_number() over (partition by sa.nas_id order by sa.updated_at) as n
            from service_accounts sa ${joins}
            join lateral (
              select l.action, l.idempotency_key from access_commands l
              where l.tenant_id = sa.tenant_id and l.target_type = 'service_account' and l.target_id = sa.id and l.action in ('suspend', 'restore')
              order by l.created_at desc limit 1
            ) last on last.action = 'suspend' and last.idempotency_key not like 'suspend:sa:%'
            where sa.status = 'suspended' and ${paid}
          ) x where n <= ${PAID_CHECK_PER_ROUTER} limit ${PAID_CHECK_TOTAL}`)
      ).rows,
    ]);

    const again = failed.length
      ? await this.db.asSystem((tx) =>
          tx
            .update(accessCommands)
            .set({ status: 'queued' })
            .where(and(inArray(accessCommands.id, failed.map((f) => f.id)), eq(accessCommands.status, 'failed')))
            .returning({ id: accessCommands.id, tenantId: accessCommands.tenantId, attempts: accessCommands.attempts }),
        )
      : [];
    for (const c of again) {
      // If the queue is down the row stays queued and `drain` sends it.
      await this.queue
        .add(QUEUES.access, 'execute', { tenantId: c.tenantId, commandId: c.id }, { jobId: `acc-${c.id}-r${c.attempts}` })
        .catch((err: Error) => this.logger.warn({ commandId: c.id, err: err.message }, 'Router command kept for the next drain'));
    }

    const slot = Math.floor(now.getTime() / 60_000);
    let switchedOn = 0;
    for (const a of off) {
      await this.db.withTenant(a.tenant_id, async (tx) => {
        // Staff may have suspended them since the list was read.
        const [still] = await tx.select({ status: customers.status }).from(customers).where(eq(customers.id, a.customer_id)).for('update');
        if (still?.status !== 'active') return;
        switchedOn++;
        await tx.update(serviceAccounts).set({ status: 'active' }).where(eq(serviceAccounts.id, a.id));
        await this.access.queueCommand(tx, {
          tenantId: a.tenant_id,
          customerId: a.customer_id,
          targetType: 'service_account',
          targetId: a.id,
          action: 'restore',
          idempotencyKey: `paid-check:restore:${a.id}:${slot}`,
          requestedByType: 'system',
        });
      });
    }
    const queued = again.length + switchedOn;
    if (queued) this.logger.warn({ triedAgain: again.length, switchedOn }, 'Paid customers without access put right');
    return { queued };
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
