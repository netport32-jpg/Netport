import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { AlertsService } from '../alerts/alerts.service';
import { DatabaseService } from '../database/database.service';
import { type AccessAction, accessCommands, nasDevices, plans, radiusSessions, routerCpes, serviceAccounts, subscriptions } from '../database/schema';
import { decryptSecret } from '../common/crypto';
import { QUEUES, QueueService } from '../queues/queue.service';
import { RouterAdapterFactory, RouterError } from './adapters';
import { HubClient } from './hub.client';
import { RadiusService } from '../radius/radius.service';
import { MAX_SESSION_SECONDS } from '../radius/radius-policy';

export const MAX_COMMAND_ATTEMPTS = 5;
const ACS_CHECK_DELAY_MS = 120_000;
const ACS_MAX_CHECKS = 15;
/** Routers report sessions every five minutes, so one not heard of for this long has ended. */
const SESSION_FRESH_MS = 15 * 60_000;

type CommandRow = typeof accessCommands.$inferSelect;

/** Commands where only the newest per target is meaningful. */
const SUPERSEDING_FAMILIES: AccessAction[][] = [['suspend', 'restore'], ['set_profile']];

/**
 * Executes queued router commands. Each run claims the row (FOR UPDATE SKIP LOCKED),
 * performs the call outside the transaction, then records an honest outcome:
 * applied / failed, or "running" with state queued_at_acs for TR-069 tasks that the
 * ACS will push on the device's next inform.
 */
@Injectable()
export class AccessProcessor {
  private readonly logger = new Logger(AccessProcessor.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly adapters: RouterAdapterFactory,
    private readonly queue: QueueService,
    private readonly hub: HubClient,
    private readonly radius: RadiusService,
    private readonly alerts: AlertsService,
  ) {}

  private async claim(tenantId: string, commandId: string): Promise<CommandRow | null> {
    return this.db.withTenant(tenantId, async (tx) => {
      const [c] = await tx.select().from(accessCommands).where(eq(accessCommands.id, commandId)).for('update', { skipLocked: true });
      if (!c || c.status !== 'queued') return null;

      const family = SUPERSEDING_FAMILIES.find((f) => f.includes(c.action));
      if (family) {
        // Only the latest command of a family for a target matters; older ones are superseded.
        const [latest] = await tx
          .select({ id: accessCommands.id })
          .from(accessCommands)
          .where(and(eq(accessCommands.targetType, c.targetType), eq(accessCommands.targetId, c.targetId), inArray(accessCommands.action, family)))
          .orderBy(desc(accessCommands.createdAt))
          .limit(1);
        if (latest && latest.id !== c.id) {
          await tx.update(accessCommands).set({ status: 'skipped', lastError: 'Superseded by a newer command', payloadEnc: null }).where(eq(accessCommands.id, c.id));
          return null;
        }
      }
      const [claimed] = await tx
        .update(accessCommands)
        .set({ status: 'running', attempts: sql`${accessCommands.attempts} + 1` })
        .where(eq(accessCommands.id, c.id))
        .returning();
      return claimed;
    });
  }

  private async finish(tenantId: string, id: string, patch: Partial<typeof accessCommands.$inferInsert>) {
    await this.db.withTenant(tenantId, (tx) => tx.update(accessCommands).set(patch).where(eq(accessCommands.id, id)));
  }

  async execute(tenantId: string, commandId: string): Promise<void> {
    const cmd = await this.claim(tenantId, commandId);
    if (!cmd) return;
    try {
      const result = await this.run(cmd);
      if (result.state === 'queued_at_acs') {
        await this.finish(tenantId, cmd.id, { result, lastError: null });
        await this.queue.add(QUEUES.access, 'acs-check', { tenantId, commandId: cmd.id, check: 1 }, { jobId: `acs-${cmd.id}-1`, delay: ACS_CHECK_DELAY_MS });
        return;
      }
      if (result.state === 'skipped') {
        await this.finish(tenantId, cmd.id, { status: 'skipped', result, lastError: typeof result.reason === 'string' ? result.reason : null, payloadEnc: null });
        return;
      }
      await this.finish(tenantId, cmd.id, { status: 'applied', appliedAt: new Date(), result, lastError: null, payloadEnc: null });
    } catch (err) {
      const e = err instanceof RouterError ? err : new RouterError((err as Error).message);
      const final = e.permanent || cmd.attempts >= MAX_COMMAND_ATTEMPTS;
      await this.finish(tenantId, cmd.id, {
        status: final ? 'failed' : 'queued',
        lastError: e.message.slice(0, 500),
        ...(final ? { payloadEnc: null } : {}),
      });
      this.logger.warn({ commandId: cmd.id, action: cmd.action, attempt: cmd.attempts, final, err: e.message }, 'Router command failed');
      // Once: after this the five-minute check keeps trying (ReconcilerService.checkPaidAccess).
      if (final && cmd.action === 'restore' && cmd.attempts <= MAX_COMMAND_ATTEMPTS) {
        // One a quarter of an hour is enough: when a router is down, all its customers fail together.
        await this.alerts.notify({
          kind: 'access.restore_failed',
          title: 'A customer could not be reconnected',
          body: `NetPort could not switch a customer back on after ${cmd.attempts} tries: ${e.message.slice(0, 200)}. It tries again every few minutes. Others on the same router may be affected; see failed commands on the ISP's Network page.`,
          severity: 'critical',
          tenantId: cmd.tenantId,
          metadata: { commandId: cmd.id, customerId: cmd.customerId, targetType: cmd.targetType },
        });
      }
      if (!final) throw e; // BullMQ retries with exponential backoff
    }
  }

  private async run(cmd: CommandRow): Promise<Record<string, unknown> & { state: string }> {
    if (cmd.targetType === 'service_account') {
      const { sa, nas } = await this.db.withTenant(cmd.tenantId, async (tx) => {
        const [row] = await tx
          .select({ sa: serviceAccounts, nas: nasDevices })
          .from(serviceAccounts)
          .innerJoin(nasDevices, eq(nasDevices.id, serviceAccounts.nasId))
          .where(eq(serviceAccounts.id, cmd.targetId));
        return row ?? { sa: null, nas: null };
      });
      if (!sa || !nas) throw new RouterError('Service account no longer exists', true);
      if (cmd.action !== 'suspend' && cmd.action !== 'restore' && cmd.action !== 'set_profile') {
        throw new RouterError(`Unsupported action ${cmd.action} for service account`, true);
      }
      let profile: string | null = null;
      if (cmd.action === 'set_profile') {
        const [row] = await this.db.withTenant(cmd.tenantId, (tx) =>
          tx
            .select({ profile: plans.serviceProfile })
            .from(subscriptions)
            .innerJoin(plans, eq(plans.id, subscriptions.planId))
            .where(eq(subscriptions.customerId, sa.customerId)),
        );
        profile = row?.profile ?? null;
        if (nas.mode !== 'radius') {
          if (!profile) return { state: 'skipped', reason: 'Plan has no router profile configured' };
          if (profile === sa.profile) return { state: 'applied', changed: false };
        }
      }
      if (nas.mode === 'radius') {
        // Nothing to push: entitlement lives in NetPort. A package change on a live session is a
        // CoA (new speed, no drop); suspend/restore — or a CoA the router refuses — drops the session
        // so the next login is decided afresh (walled garden, or full service).
        if (!nas.tunnelIp || !nas.radiusSecretEnc) throw new RouterError('RADIUS router is missing its tunnel address or secret', true);
        const target = { tunnelIp: nas.tunnelIp, secret: decryptSecret(nas.radiusSecretEnc, cmd.tenantId), username: sa.username };
        let via: 'coa' | 'disconnect' = 'disconnect';
        let r: { acked: boolean; answered?: boolean } = { acked: false };
        if (cmd.action === 'set_profile') {
          const d = await this.radius.decisionFor(cmd.tenantId, sa.username);
          if (d.result === 'accept') {
            r = await this.hub.coa({ ...target, rateLimit: String(d.reply['Mikrotik-Rate-Limit']), sessionTimeout: Number(d.reply['Session-Timeout']) });
            if (r.acked) via = 'coa';
          }
        }
        if (via === 'disconnect') r = await this.hub.disconnect(target);
        await this.db.withTenant(cmd.tenantId, (tx) =>
          tx
            .update(serviceAccounts)
            .set({
              lastSyncedAt: new Date(),
              ...(cmd.action === 'set_profile' ? { profile } : { status: cmd.action === 'restore' ? 'active' : 'suspended' }),
            })
            .where(eq(serviceAccounts.id, sa.id)),
        );
        // NetPort already decides the next login. What is left is a session still running the old way.
        if (!r.acked && (await this.unanswered(cmd.tenantId, sa.id, nas.id, sa.username, r.answered))) {
          throw new RouterError('The router did not confirm the change');
        }
        return { state: 'applied', via: `radius_${via}`, acked: r.acked };
      }
      const core = this.adapters.core({
        host: nas.host,
        port: nas.port,
        useTls: nas.useTls,
        username: nas.apiUsername,
        password: decryptSecret(nas.apiPasswordEnc, cmd.tenantId),
      });
      try {
        if (cmd.action === 'set_profile') {
          const r = await core.setProfile(sa.type, sa.username, profile!);
          await this.db.withTenant(cmd.tenantId, async (tx) => {
            await tx.update(serviceAccounts).set({ profile, lastSyncedAt: new Date() }).where(eq(serviceAccounts.id, sa.id));
            await tx.update(nasDevices).set({ status: 'online', lastSeenAt: new Date(), lastError: null }).where(eq(nasDevices.id, nas.id));
          });
          return { state: 'applied', ...r };
        }
        const r = await core.setEnabled(sa.type, sa.username, cmd.action === 'restore');
        await this.db.withTenant(cmd.tenantId, async (tx) => {
          await tx.update(serviceAccounts).set({ status: cmd.action === 'restore' ? 'active' : 'suspended', lastSyncedAt: new Date() }).where(eq(serviceAccounts.id, sa.id));
          await tx.update(nasDevices).set({ status: 'online', lastSeenAt: new Date(), lastError: null }).where(eq(nasDevices.id, nas.id));
        });
        return { state: 'applied', ...r };
      } catch (err) {
        if (err instanceof RouterError && !err.permanent) {
          await this.db.withTenant(cmd.tenantId, (tx) => tx.update(nasDevices).set({ status: 'offline', lastError: err.message.slice(0, 300) }).where(eq(nasDevices.id, nas.id)));
        }
        throw err;
      }
    }

    const [cpe] = await this.db.withTenant(cmd.tenantId, (tx) => tx.select().from(routerCpes).where(eq(routerCpes.id, cmd.targetId)));
    if (!cpe) throw new RouterError('Router no longer exists', true);
    const payload = cmd.payloadEnc ? (JSON.parse(decryptSecret(cmd.payloadEnc, cmd.tenantId)) as { password?: string }) : {};

    if (cpe.adapter === 'mikrotik_rest') {
      if (!cpe.managementIp || !cpe.apiUsername || !cpe.apiPasswordEnc) throw new RouterError('Router management access is not configured', true);
      const adapter = this.adapters.cpe({
        host: cpe.managementIp,
        port: cpe.managementPort ?? (cpe.managementUseTls ? 443 : 80),
        useTls: cpe.managementUseTls,
        username: cpe.apiUsername,
        password: decryptSecret(cpe.apiPasswordEnc, cmd.tenantId),
      });
      if (cmd.action === 'set_wifi_password') {
        if (!payload.password) throw new RouterError('Missing password payload', true);
        const r = await adapter.setWifiPassword(payload.password, cpe.wifiInterface);
        await this.markPasswordChanged(cmd.tenantId, cpe.id);
        return { state: 'applied', ...r };
      }
      if (cmd.action === 'reboot') {
        await adapter.reboot();
        return { state: 'applied' };
      }
    }

    if (cpe.adapter === 'tr069_genieacs') {
      if (!cpe.acsDeviceId) throw new RouterError('Router has no ACS device id', true);
      const acs = this.adapters.acs();
      if (cmd.action === 'set_wifi_password') {
        if (!payload.password) throw new RouterError('Missing password payload', true);
        const r = await acs.setWifiPassword(cpe.acsDeviceId, payload.password);
        if (r.state === 'applied') await this.markPasswordChanged(cmd.tenantId, cpe.id);
        return r;
      }
      if (cmd.action === 'reboot') return acs.reboot(cpe.acsDeviceId);
    }

    throw new RouterError(cpe.adapter === 'none' ? 'This router does not support remote management' : `Unsupported action ${cmd.action}`, true);
  }

  /**
   * Whether "not acknowledged" means the change did not happen. A router refuses when the customer
   * has no session there, which is normal: nothing is running, so nothing has to change. A hub that
   * says whether the router replied is believed; otherwise the session records tell the two apart:
   * one the router reported lately is still running, and one it stopped reporting has ended, unless
   * the whole router went quiet.
   */
  private async unanswered(tenantId: string, serviceAccountId: string, nasId: string, username: string, answered?: boolean): Promise<boolean> {
    if (answered !== undefined) return !answered;
    const fresh = new Date(Date.now() - SESSION_FRESH_MS);
    const [open] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ id: radiusSessions.id })
        .from(radiusSessions)
        .where(
          and(
            eq(radiusSessions.serviceAccountId, serviceAccountId),
            eq(radiusSessions.nasId, nasId),
            eq(radiusSessions.username, username),
            isNull(radiusSessions.stoppedAt),
            gt(radiusSessions.updatedAt, new Date(Date.now() - MAX_SESSION_SECONDS * 1000)),
            sql`(${radiusSessions.updatedAt} > ${fresh} or not exists (
              select 1 from ${nasDevices} n where n.id = ${nasId} and (n.last_seen_at > ${fresh}
                or exists (select 1 from ${radiusSessions} o where o.nas_id = n.id and o.updated_at > ${fresh}))))`,
          ),
        )
        .limit(1),
    );
    return !!open;
  }

  private async markPasswordChanged(tenantId: string, cpeId: string) {
    await this.db.withTenant(tenantId, (tx) =>
      tx.update(routerCpes).set({ lastPasswordChangeAt: new Date(), status: 'online', lastSeenAt: new Date() }).where(eq(routerCpes.id, cpeId)),
    );
  }

  /** Follow up a TR-069 task until the ACS has delivered (or faulted) it. */
  async checkAcs(tenantId: string, commandId: string, check: number): Promise<void> {
    const [cmd] = await this.db.withTenant(tenantId, (tx) => tx.select().from(accessCommands).where(eq(accessCommands.id, commandId)));
    if (!cmd || cmd.status !== 'running') return;
    const taskId = (cmd.result as { taskId?: string } | null)?.taskId;
    const [cpe] = await this.db.withTenant(tenantId, (tx) => tx.select().from(routerCpes).where(eq(routerCpes.id, cmd.targetId)));
    if (!taskId || !cpe?.acsDeviceId) {
      await this.finish(tenantId, cmd.id, { status: 'failed', lastError: 'Lost track of ACS task', payloadEnc: null });
      return;
    }
    const acs = this.adapters.acs();
    const pending = await acs.taskPending(taskId).catch(() => true);
    if (!pending) {
      const fault = await acs.taskFault(cpe.acsDeviceId);
      if (fault) {
        await this.finish(tenantId, cmd.id, { status: 'failed', lastError: fault.slice(0, 500), payloadEnc: null });
      } else {
        await this.finish(tenantId, cmd.id, { status: 'applied', appliedAt: new Date(), result: { ...(cmd.result ?? {}), state: 'applied' }, payloadEnc: null });
        if (cmd.action === 'set_wifi_password') await this.markPasswordChanged(tenantId, cpe.id);
      }
      return;
    }
    if (check >= ACS_MAX_CHECKS) {
      await this.finish(tenantId, cmd.id, { status: 'failed', lastError: 'Device did not contact the ACS in time', payloadEnc: null });
      return;
    }
    await this.queue.add(QUEUES.access, 'acs-check', { tenantId, commandId, check: check + 1 }, { jobId: `acs-${commandId}-${check + 1}`, delay: ACS_CHECK_DELAY_MS });
  }

  /** Re-enqueue commands left queued (lost jobs, worker restarts) and unstick stale runs. */
  async drain(): Promise<number> {
    const stale = await this.db.asSystem(async (tx) => {
      await tx
        .update(accessCommands)
        .set({ status: 'queued' })
        .where(and(eq(accessCommands.status, 'running'), lt(accessCommands.updatedAt, new Date(Date.now() - 15 * 60_000)), sql`coalesce(${accessCommands.result}->>'state','') <> 'queued_at_acs'`));
      return tx
        .select({ id: accessCommands.id, tenantId: accessCommands.tenantId, attempts: accessCommands.attempts })
        .from(accessCommands)
        .where(and(eq(accessCommands.status, 'queued'), lt(accessCommands.updatedAt, new Date(Date.now() - 60_000))))
        .limit(500);
    });
    for (const c of stale) {
      await this.queue.add(QUEUES.access, 'execute', { tenantId: c.tenantId, commandId: c.id }, { jobId: `acc-${c.id}-d${c.attempts}` });
    }
    return stale.length;
  }
}
