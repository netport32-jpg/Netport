import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { validityOf } from '../billing/billing.service';
import { addValidity } from '../billing/period';
import { notFound } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { accessCommands, customers, nasDevices, payments, plans, radiusSessions, serviceAccounts, subscriptions, tenantSettings } from '../database/schema';
import { IncidentsService } from '../incidents/incidents.service';
import { MB } from '../radius/radius-policy';
import { TenantSettingsService } from '../tenancy/tenant-settings.service';
import { explainConnection, LIMITS, type ConnectionAnswer, type ConnectionFacts } from './connection-rules';

/** Collects what is known about one customer's line and lets the rules name the cause. */
@Injectable()
export class ConnectionCheckService {
  constructor(
    private readonly db: DatabaseService,
    private readonly incidents: IncidentsService,
    private readonly settings: TenantSettingsService,
  ) {}

  async check(tenantId: string, customerId: string): Promise<ConnectionAnswer & { checkedAt: string }> {
    const [outage] = await this.incidents.forCustomer(tenantId, customerId);
    const { selfServicePause } = await this.settings.features(tenantId);
    const now = new Date();
    const facts = await this.db.withTenant(tenantId, (tx) => this.facts(tx, tenantId, customerId, now));
    const answer = explainConnection(
      {
        ...facts,
        canResume: !!selfServicePause,
        outage: outage ? { ref: outage.ref, message: outage.message, eta: outage.eta ? new Date(outage.eta) : null } : null,
        serverUpSeconds: process.uptime(),
      },
      env.ROUTER_HEARTBEAT_STALE_SECONDS,
      now,
    );
    return { ...answer, checkedAt: now.toISOString() };
  }

  private async facts(tx: Tx, tenantId: string, customerId: string, now: Date): Promise<Omit<ConnectionFacts, 'canResume' | 'outage' | 'serverUpSeconds'>> {
    const [row] = await tx
      .select({ c: customers, sub: subscriptions, plan: plans, timezone: tenantSettings.timezone })
      .from(customers)
      .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .leftJoin(tenantSettings, eq(tenantSettings.tenantId, customers.tenantId))
      .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)));
    if (!row) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    const accounts = await tx.select({ type: serviceAccounts.type, status: serviceAccounts.status, nasId: serviceAccounts.nasId }).from(serviceAccounts).where(eq(serviceAccounts.customerId, customerId));
    // An open session with news beats one that ended later on another device.
    const [session] = await tx
      .select()
      .from(radiusSessions)
      .where(eq(radiusSessions.customerId, customerId))
      .orderBy(sql`(${radiusSessions.stoppedAt} is null and ${radiusSessions.updatedAt} > now() - interval '15 minutes') desc`, desc(radiusSessions.startedAt))
      .limit(1);
    const nasId = session?.nasId ?? accounts[0]?.nasId ?? null;
    const [router] = nasId ? await tx.select({ lastHeartbeatAt: nasDevices.lastHeartbeatAt }).from(nasDevices).where(eq(nasDevices.id, nasId)) : [];
    const [others] = nasId
      ? await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(radiusSessions)
          .where(
            and(
              eq(radiusSessions.tenantId, tenantId),
              eq(radiusSessions.nasId, nasId),
              isNull(radiusSessions.stoppedAt),
              gt(radiusSessions.updatedAt, new Date(now.getTime() - LIMITS.sessionFreshMs)),
              sql`${radiusSessions.customerId} is distinct from ${customerId}`,
            ),
          )
      : [];
    const [waiting] = await tx
      .select({ status: payments.status, at: payments.createdAt })
      .from(payments)
      .where(and(eq(payments.customerId, customerId), inArray(payments.status, ['pending_approval', 'pending', 'processing']), gt(payments.createdAt, new Date(now.getTime() - LIMITS.approvalWaitMs))))
      // Money staff must confirm says more than a prompt nobody answered.
      .orderBy(sql`(${payments.status} = 'pending_approval') desc`, desc(payments.createdAt))
      .limit(1);
    // The last order for each of their lines; an older failure that was put right does not count.
    const later = tx
      .select({ one: sql`1` })
      .from(sql`access_commands later`)
      .where(sql`later.target_id = ${accessCommands.targetId} and later.tenant_id = ${accessCommands.tenantId} and later.action in ('restore', 'suspend') and later.created_at > ${accessCommands.createdAt}`);
    const [restore] = await tx
      .select({ status: accessCommands.status, at: accessCommands.createdAt })
      .from(accessCommands)
      .where(
        and(
          eq(accessCommands.customerId, customerId),
          eq(accessCommands.targetType, 'service_account'),
          eq(accessCommands.action, 'restore'),
          inArray(accessCommands.status, ['queued', 'running', 'failed']),
          notExists(later),
        ),
      )
      .orderBy(desc(accessCommands.createdAt))
      .limit(1);
    const { c, sub, plan } = row;
    // A package that only slows down after its data is used keeps them online.
    const capBytes = plan?.dataCapMb && !plan.fupMbps ? plan.dataCapMb * MB : null;
    return {
      customerStatus: c.status,
      suspensionReason: c.suspensionReason,
      subscription: sub ? { status: sub.status, expiresAt: sub.expiresAt, pausedUntil: sub.pausedUntil } : null,
      waitingPayment: waiting ? { kind: waiting.status === 'pending_approval' ? 'approval' : 'provider', at: waiting.at } : null,
      accounts: accounts.map(({ type, status }) => ({ type, status })),
      restore: restore ? { status: restore.status as 'queued' | 'running' | 'failed', at: restore.at } : null,
      renewedAt: sub?.lastRenewedAt ?? sub?.startedAt ?? null,
      plan: plan ? { timeWindow: plan.timeWindow, capBytes } : null,
      usedBytes: capBytes && plan && sub?.expiresAt ? await this.used(tx, customerId, sub.expiresAt, plan) : 0,
      timezone: row.timezone ?? 'Africa/Nairobi',
      router: router ?? null,
      session: session ? { startedAt: session.startedAt, updatedAt: session.updatedAt, stoppedAt: session.stoppedAt, cause: session.terminateCause } : null,
      othersOnline: others?.n ?? 0,
    };
  }

  /** Data used in this paid period, counted the way the sign-in check counts it (radius.service). */
  private async used(tx: Tx, customerId: string, expiresAt: Date, plan: typeof plans.$inferSelect): Promise<number> {
    const start = new Date(2 * expiresAt.getTime() - addValidity(expiresAt, validityOf(plan)).getTime());
    const [{ used }] = await tx
      .select({ used: sql<string>`coalesce(sum(${radiusSessions.inputBytes} + ${radiusSessions.outputBytes}), 0)` })
      .from(radiusSessions)
      .where(and(eq(radiusSessions.customerId, customerId), gt(radiusSessions.startedAt, new Date(start.getTime() - 1))));
    return Number(used);
  }
}
