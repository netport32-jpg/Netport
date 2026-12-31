import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { AuditService } from '../../audit/audit.service';
import { env } from '../../config/env';
import { conflict, notFound, unprocessable } from '../../common/errors';
import { nextTenantNumber } from '../../common/numbering';
import type { StaffPrincipal } from '../../common/principal';
import { DatabaseService, type Tx } from '../../database/database.service';
import {
  ACTIVE_UPDATE_ITEM,
  DEFAULT_ROUTER_UPDATE_PREFS,
  incidents,
  nasDevices,
  routerosReleases,
  routerUpdateItems,
  routerUpdateRuns,
  serviceAccounts,
  sites,
  staffUsers,
  tenantSettings,
  tenants,
  type RouterOsChannel,
  type RouterUpdatePrefs,
} from '../../database/schema';
import { MessagingService } from '../../messaging/messaging.service';
import { tenantUrl } from '../../tenancy/portal-url';
import { RouterAdapterFactory, RouterError, restTargetOf, type MikrotikRest } from '../adapters';
import { SCRIPT_VERSION } from '../script-generator';
import { RouterOsReleasesService } from './releases.service';
import { compareVersions, inWindow, parseVersion, sameVersion, updateStatus, type ReleaseLite } from './routeros-version';

type RunRow = typeof routerUpdateRuns.$inferSelect;
type ItemRow = typeof routerUpdateItems.$inferSelect;
type NasRow = typeof nasDevices.$inferSelect;

/** RouterOS needs room to download the packages (~12–16 MB depending on architecture). */
const MIN_FREE_HDD = 16 * 1024 * 1024;
const ONLINE_WITHIN_MS = 3 * 60_000;
const BACKUP_NAME = 'netport-pre-update';

export interface CreateRunInput {
  nasIds: string[];
  channel?: RouterOsChannel;
  /** null/undefined window = start now. */
  windowStart?: string | null;
  windowEnd?: string | null;
  batchSize?: number;
  canaryNasId?: string | null;
  upgradeFirmware?: boolean;
}

/** RouterOS REST returns every value as a string (sometimes a number); anything else counts as empty. */
const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/**
 * Router update centre (§29.1): know (versions vs MikroTik's channels), notify (security fixes),
 * update safely (pre-checks, config export, canary, batches inside the maintenance window, wait for
 * the heartbeat on the new version, RouterBOARD firmware, halt on the first failure).
 * Never a major-version jump: v6 → v7 stays a technician-present job.
 */
@Injectable()
export class RouterUpdatesService {
  private readonly logger = new Logger(RouterUpdatesService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly feed: RouterOsReleasesService,
    private readonly adapters: RouterAdapterFactory,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- settings

  async prefs(tx: Tx, tenantId: string): Promise<RouterUpdatePrefs> {
    const [s] = await tx.select({ p: tenantSettings.routerUpdatePrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return { ...DEFAULT_ROUTER_UPDATE_PREFS, ...(s?.p ?? {}) };
  }

  async setPrefs(tenantId: string, patch: Partial<RouterUpdatePrefs>) {
    return this.db.tx(async (tx) => {
      const next = { ...(await this.prefs(tx, tenantId)), ...patch };
      await tx.update(tenantSettings).set({ routerUpdatePrefs: next }).where(eq(tenantSettings.tenantId, tenantId));
      return next;
    });
  }

  private async releases(): Promise<Map<RouterOsChannel, ReleaseLite[]>> {
    const rows = await this.db.asSystem((tx) => tx.select({ channel: routerosReleases.channel, version: routerosReleases.version, security: routerosReleases.security }).from(routerosReleases));
    const map = new Map<RouterOsChannel, ReleaseLite[]>();
    for (const r of rows) map.set(r.channel, [...(map.get(r.channel) ?? []), { version: r.version, security: r.security }]);
    return map;
  }

  private latestOf(rel: Map<RouterOsChannel, ReleaseLite[]>, channel: RouterOsChannel): string | null {
    return [...(rel.get(channel) ?? [])].sort((a, b) => compareVersions(b.version, a.version))[0]?.version ?? null;
  }

  // ---------------------------------------------------------------- know

  /** Every router with its update status, plus what needs attention. */
  async overview(tenantId: string) {
    const rel = await this.releases();
    const safe = (await this.feed.safeVersions()).versions;
    return this.db.tx(async (tx) => {
      const prefs = await this.prefs(tx, tenantId);
      const rows = await tx
        .select({ n: nasDevices, site: sites.name })
        .from(nasDevices)
        .leftJoin(sites, eq(sites.id, nasDevices.siteId))
        .orderBy(asc(sites.name), asc(nasDevices.name));
      const active = await tx
        .select({ nasId: routerUpdateItems.nasId, status: routerUpdateItems.status, runId: routerUpdateItems.runId })
        .from(routerUpdateItems)
        .where(inArray(routerUpdateItems.status, ['pending', ...ACTIVE_UPDATE_ITEM]));
      const routers = rows.map(({ n, site }) => {
        const channel = ((n.facts.updateChannel as RouterOsChannel | undefined) ?? prefs.channel);
        const st = updateStatus(n.routerOsVersion, rel.get(channel) ?? [], safe);
        const inRun = active.find((a) => a.nasId === n.id);
        return {
          id: n.id,
          name: n.name,
          site: site ?? null,
          online: !!n.lastHeartbeatAt && Date.now() - n.lastHeartbeatAt.getTime() < ONLINE_WITHIN_MS,
          lastHeartbeatAt: n.lastHeartbeatAt?.toISOString() ?? null,
          version: n.routerOsVersion ? n.routerOsVersion.split(' ')[0] : null,
          board: n.boardName,
          architecture: n.facts.architecture ?? null,
          channel,
          status: st.status,
          latest: st.latest,
          freeHddBytes: n.facts.freeHddBytes ?? null,
          firmwareCurrent: n.facts.firmwareCurrent ?? null,
          firmwareUpgrade: n.facts.firmwareUpgrade ?? null,
          firmwareUpdate: !!n.facts.firmwareCurrent && !!n.facts.firmwareUpgrade && n.facts.firmwareCurrent !== n.facts.firmwareUpgrade,
          scriptOutdated: (n.facts.scriptVersion ?? 1) < SCRIPT_VERSION,
          inRollout: inRun ? { runId: inRun.runId, status: inRun.status } : null,
        };
      });
      const count = (s: string) => routers.filter((r) => r.status === s).length;
      return {
        prefs,
        latest: Object.fromEntries((['long-term', 'stable', 'testing'] as RouterOsChannel[]).map((c) => [c, this.latestOf(rel, c)])),
        summary: {
          routers: routers.length,
          upToDate: count('up_to_date'),
          updateAvailable: count('update_available'),
          securityUpdate: count('security_update'),
          unsupported: count('unsupported'),
          unknown: count('unknown'),
          firmwareUpdate: routers.filter((r) => r.firmwareUpdate).length,
          scriptOutdated: routers.filter((r) => r.scriptOutdated && r.version).length,
        },
        routers,
      };
    });
  }

  // ---------------------------------------------------------------- plan

  async createRun(s: StaffPrincipal, input: CreateRunInput) {
    const rel = await this.releases();
    const created = await this.db.tx(async (tx) => {
      const prefs = await this.prefs(tx, s.tenantId);
      const channel = input.channel ?? prefs.channel;
      const target = this.latestOf(rel, channel);
      if (!target) throw unprocessable('NO_RELEASE_KNOWN', `No ${channel} release known yet. Try again after the next check.`);
      const targetMajor = parseVersion(target)!.major;
      const nas = await tx.select().from(nasDevices).where(inArray(nasDevices.id, input.nasIds));
      if (nas.length !== new Set(input.nasIds).size) throw notFound('Router', 'NAS_NOT_FOUND');
      const busy = new Set(
        (await tx.select({ nasId: routerUpdateItems.nasId }).from(routerUpdateItems).where(and(inArray(routerUpdateItems.nasId, input.nasIds), inArray(routerUpdateItems.status, ['pending', ...ACTIVE_UPDATE_ITEM])))).map((r) => r.nasId),
      );
      const skipped: { nasId: string; name: string; reason: string }[] = [];
      const eligible: NasRow[] = [];
      for (const n of nas) {
        const v = parseVersion(n.routerOsVersion);
        const reason = !v
          ? 'Version unknown (no heartbeat yet)'
          : v.major !== targetMajor
            ? `RouterOS ${v.major} → ${targetMajor} is a major change: do it on site with a technician`
            : compareVersions(n.routerOsVersion, target) >= 0
              ? `Already on ${n.routerOsVersion!.split(' ')[0]}`
              : busy.has(n.id)
                ? 'Already in another rollout'
                : n.mode === 'api' && !n.apiPasswordEnc
                  ? 'No API access'
                  : null;
        if (reason) skipped.push({ nasId: n.id, name: n.name, reason });
        else eligible.push(n);
      }
      if (!eligible.length) throw unprocessable('NOTHING_TO_UPDATE', skipped.map((x) => `${x.name}: ${x.reason}`).join('; '));

      // Canary: the one asked for, else the router with the fewest customers on it.
      let canary = eligible.find((n) => n.id === input.canaryNasId);
      if (!canary) {
        const load = await tx
          .select({ nasId: serviceAccounts.nasId, n: sql<number>`count(*)::int` })
          .from(serviceAccounts)
          .where(inArray(serviceAccounts.nasId, eligible.map((n) => n.id)))
          .groupBy(serviceAccounts.nasId);
        const size = (id: string) => load.find((l) => l.nasId === id)?.n ?? 0;
        canary = [...eligible].sort((a, b) => size(a.id) - size(b.id))[0];
      }
      const rest = eligible.filter((n) => n.id !== canary.id).sort((a, b) => (a.siteId ?? '').localeCompare(b.siteId ?? '') || a.name.localeCompare(b.name));
      const windowed = input.windowStart !== null && input.windowEnd !== null;
      const [run] = await tx
        .insert(routerUpdateRuns)
        .values({
          tenantId: s.tenantId,
          number: await nextTenantNumber(tx, routerUpdateRuns, s.tenantId, 'router-update'),
          channel,
          targetVersion: target,
          windowStart: windowed ? (input.windowStart ?? prefs.windowStart) : null,
          windowEnd: windowed ? (input.windowEnd ?? prefs.windowEnd) : null,
          batchSize: input.batchSize ?? prefs.batchSize,
          upgradeFirmware: input.upgradeFirmware ?? true,
          createdById: s.id,
        })
        .returning();
      await tx.insert(routerUpdateItems).values(
        [canary, ...rest].map((n, position) => ({ tenantId: s.tenantId, runId: run.id, nasId: n.id, position, fromVersion: n.routerOsVersion?.split(' ')[0] ?? null, toVersion: target })),
      );
      return { run, skipped };
    });
    await this.audit.record({
      action: 'router_update.scheduled',
      targetType: 'router_update',
      targetId: created.run.id,
      metadata: { target: created.run.targetVersion, channel: created.run.channel, routers: input.nasIds.length - created.skipped.length, skipped: created.skipped.length },
    });
    return { ...(await this.detail(created.run.id)), skipped: created.skipped };
  }

  async cancel(s: StaffPrincipal, id: string) {
    await this.db.tx(async (tx) => {
      const [r] = await tx.select().from(routerUpdateRuns).where(eq(routerUpdateRuns.id, id)).for('update');
      if (!r) throw notFound('Rollout', 'ROLLOUT_NOT_FOUND');
      if (r.status === 'done' || r.status === 'cancelled') throw conflict('ROLLOUT_FINISHED', `This rollout is already ${r.status}`);
      await tx.update(routerUpdateRuns).set({ status: 'cancelled', finishedAt: new Date(), haltReason: `Stopped by ${s.name}` }).where(eq(routerUpdateRuns.id, id));
      // Routers mid-install keep going (they can't be stopped); nothing new starts.
      await tx.update(routerUpdateItems).set({ status: 'skipped', step: 'Rollout stopped' }).where(and(eq(routerUpdateItems.runId, id), eq(routerUpdateItems.status, 'pending')));
    });
    await this.audit.record({ action: 'router_update.cancelled', targetType: 'router_update', targetId: id });
    return this.detail(id);
  }

  /** After a halt: someone looked, and wants the rest to carry on (the failed router stays failed). */
  async resume(id: string) {
    await this.db.tx(async (tx) => {
      const [r] = await tx
        .update(routerUpdateRuns)
        .set({ status: 'running', haltReason: null })
        .where(and(eq(routerUpdateRuns.id, id), eq(routerUpdateRuns.status, 'halted')))
        .returning({ id: routerUpdateRuns.id });
      if (!r) throw conflict('ROLLOUT_NOT_HALTED', 'Only a halted rollout can be resumed');
    });
    await this.audit.record({ action: 'router_update.resumed', targetType: 'router_update', targetId: id });
    return this.detail(id);
  }

  // ---------------------------------------------------------------- reads

  async runs(limit = 20) {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({
          r: routerUpdateRuns,
          total: sql<number>`(select count(*)::int from router_update_items i where i.run_id = ${routerUpdateRuns.id})`,
          done: sql<number>`(select count(*)::int from router_update_items i where i.run_id = ${routerUpdateRuns.id} and i.status = 'done')`,
          failed: sql<number>`(select count(*)::int from router_update_items i where i.run_id = ${routerUpdateRuns.id} and i.status = 'failed')`,
        })
        .from(routerUpdateRuns)
        .orderBy(desc(routerUpdateRuns.createdAt))
        .limit(limit);
      return rows.map(({ r, total, done, failed }) => ({ ...this.runView(r), total, done, failed }));
    });
  }

  private runView(r: RunRow) {
    return {
      id: r.id,
      ref: `UPD-${r.number}`,
      channel: r.channel,
      targetVersion: r.targetVersion,
      status: r.status,
      windowStart: r.windowStart,
      windowEnd: r.windowEnd,
      batchSize: r.batchSize,
      upgradeFirmware: r.upgradeFirmware,
      haltReason: r.haltReason,
      createdAt: r.createdAt.toISOString(),
      startedAt: r.startedAt?.toISOString() ?? null,
      finishedAt: r.finishedAt?.toISOString() ?? null,
    };
  }

  async detail(id: string) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(routerUpdateRuns).where(eq(routerUpdateRuns.id, id));
      if (!r) throw notFound('Rollout', 'ROLLOUT_NOT_FOUND');
      const items = await tx
        .select({ i: routerUpdateItems, name: nasDevices.name })
        .from(routerUpdateItems)
        .innerJoin(nasDevices, eq(nasDevices.id, routerUpdateItems.nasId))
        .where(eq(routerUpdateItems.runId, id))
        .orderBy(asc(routerUpdateItems.position));
      const [by] = r.createdById ? await tx.select({ name: staffUsers.fullName }).from(staffUsers).where(eq(staffUsers.id, r.createdById)) : [];
      return {
        ...this.runView(r),
        createdBy: by?.name ?? null,
        items: items.map(({ i, name }) => ({
          nasId: i.nasId,
          name,
          canary: i.position === 0,
          status: i.status,
          step: i.step,
          error: i.error,
          fromVersion: i.fromVersion,
          toVersion: i.toVersion,
          firmwareFrom: i.firmwareFrom,
          firmwareTo: i.firmwareTo,
          startedAt: i.startedAt?.toISOString() ?? null,
          finishedAt: i.finishedAt?.toISOString() ?? null,
        })),
      };
    });
  }

  // ---------------------------------------------------------------- execute (worker, every minute)

  async tick(): Promise<void> {
    const due = await this.db.asSystem((tx) =>
      tx.select({ id: routerUpdateRuns.id, tenantId: routerUpdateRuns.tenantId }).from(routerUpdateRuns).where(inArray(routerUpdateRuns.status, ['scheduled', 'running'])),
    );
    for (const r of due) {
      await this.tickRun(r.tenantId, r.id).catch((err) => this.logger.error({ err, run: r.id }, 'Rollout tick failed'));
    }
  }

  async tickRun(tenantId: string, runId: string): Promise<void> {
    const load = () =>
      this.db.withTenant(tenantId, async (tx) => {
        const [run] = await tx.select().from(routerUpdateRuns).where(eq(routerUpdateRuns.id, runId));
        const items = await tx.select().from(routerUpdateItems).where(eq(routerUpdateItems.runId, runId)).orderBy(asc(routerUpdateItems.position));
        const [s] = await tx.select({ tz: tenantSettings.timezone }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
        return { run, items, tz: s?.tz ?? 'Africa/Nairobi' };
      });
    let { run, items, tz } = await load();
    if (!run || (run.status !== 'scheduled' && run.status !== 'running')) return;

    for (const item of items.filter((i) => (ACTIVE_UPDATE_ITEM as readonly string[]).includes(i.status))) await this.advance(run, item);
    ({ run, items, tz } = await load());

    if (run.status !== 'scheduled' && run.status !== 'running') return; // halted by a failure just now
    const pending = items.filter((i) => i.status === 'pending');
    const activeCount = items.filter((i) => (ACTIVE_UPDATE_ITEM as readonly string[]).includes(i.status)).length;
    if (!pending.length && !activeCount) {
      await this.db.withTenant(tenantId, (tx) => tx.update(routerUpdateRuns).set({ status: 'done', finishedAt: new Date() }).where(eq(routerUpdateRuns.id, runId)));
      await this.audit.record({ tenantId, action: 'router_update.finished', targetType: 'router_update', targetId: runId, metadata: { done: items.filter((i) => i.status === 'done').length, failed: items.filter((i) => i.status === 'failed').length } });
      return;
    }
    if (run.windowStart && run.windowEnd && !inWindow(new Date(), tz, run.windowStart, run.windowEnd)) return;
    if (run.status === 'scheduled') {
      await this.db.withTenant(tenantId, (tx) => tx.update(routerUpdateRuns).set({ status: 'running', startedAt: new Date() }).where(and(eq(routerUpdateRuns.id, runId), eq(routerUpdateRuns.status, 'scheduled'))));
      run = { ...run, status: 'running', startedAt: run.startedAt ?? new Date() };
    }
    // Canary alone first; the rest only once it is done (or was skipped).
    const canary = items[0];
    if (canary.status === 'pending') return void (await this.start(run, canary));
    if ((ACTIVE_UPDATE_ITEM as readonly string[]).includes(canary.status)) return;
    for (const item of pending.slice(0, Math.max(0, run.batchSize - activeCount))) await this.start(run, item);
  }

  private async halt(run: RunRow, reason: string) {
    const halted = await this.db.withTenant(run.tenantId, (tx) =>
      tx
        .update(routerUpdateRuns)
        .set({ status: 'halted', haltReason: reason.slice(0, 500) })
        .where(and(eq(routerUpdateRuns.id, run.id), inArray(routerUpdateRuns.status, ['scheduled', 'running'])))
        .returning({ id: routerUpdateRuns.id }),
    );
    if (!halted.length) return;
    await this.audit.record({ tenantId: run.tenantId, action: 'router_update.halted', targetType: 'router_update', targetId: run.id, metadata: { reason } });
    await this.tellCreator(run, `UPD-${run.number} stopped: ${reason}`).catch((err) => this.logger.error({ err, run: run.id }, 'Halt notice failed'));
  }

  private async tellCreator(run: RunRow, text: string) {
    const who = await this.db.withTenant(run.tenantId, async (tx) => {
      const [u] = run.createdById ? await tx.select({ email: staffUsers.email }).from(staffUsers).where(eq(staffUsers.id, run.createdById)) : [];
      const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, run.tenantId));
      return { email: u?.email, slug: t?.slug ?? '' };
    });
    if (!who.email) return;
    await this.messaging.queueEmail({ to: who.email, subject: text.slice(0, 120), text: `${text}\n\nOpen the update centre: ${tenantUrl(who.slug, `/admin/router-updates/${run.id}`)}` }, `rollout:${run.id}:halted:${Date.now()}`, { tenantId: run.tenantId, messageClass: 'staff' });
  }

  private async setItem(tenantId: string, id: string, patch: Partial<typeof routerUpdateItems.$inferInsert>, from?: ItemRow['status'][]) {
    const where = from ? and(eq(routerUpdateItems.id, id), inArray(routerUpdateItems.status, from)) : eq(routerUpdateItems.id, id);
    const rows = await this.db.withTenant(tenantId, (tx) => tx.update(routerUpdateItems).set(patch).where(where).returning({ id: routerUpdateItems.id }));
    return rows.length > 0;
  }

  /** A failed router halts the whole rollout at once (auto-halt, §29.1); resuming carries on with the rest. */
  private async fail(run: RunRow, item: ItemRow, error: string) {
    await this.setItem(item.tenantId, item.id, { status: 'failed', error: error.slice(0, 500), finishedAt: new Date() });
    await this.halt(run, `${item.position === 0 ? 'Canary' : 'Router'} failed: ${error}`);
  }

  private async nas(tenantId: string, id: string): Promise<NasRow> {
    return this.db.withTenant(tenantId, async (tx) => (await tx.select().from(nasDevices).where(eq(nasDevices.id, id)))[0]);
  }

  /** Pre-checks, config export, channel, check, install. Claimed by a guarded status flip. */
  private async start(run: RunRow, item: ItemRow) {
    if (!(await this.setItem(run.tenantId, item.id, { status: 'installing', step: 'Checking the router', startedAt: new Date(), error: null }, ['pending']))) return;
    const n = await this.nas(run.tenantId, item.nasId);
    const wait = (step: string) => this.setItem(run.tenantId, item.id, { status: 'pending', step, startedAt: null });
    try {
      if (!n.lastHeartbeatAt || Date.now() - n.lastHeartbeatAt.getTime() > ONLINE_WITHIN_MS) return void (await this.fail(run, item, 'Router is offline'));
      const outage = await this.db.withTenant(run.tenantId, async (tx) =>
        (
          await tx
            .select({ id: incidents.id })
            .from(incidents)
            .where(and(ne(incidents.status, 'resolved'), or(sql`${n.id}::uuid = any(${incidents.nasIds})`, n.siteId ? eq(incidents.siteId, n.siteId) : sql`false`)))
            .limit(1)
        )[0],
      );
      if (outage) return void (await wait('Waiting: there is an open outage at this site'));

      const rest = this.adapters.rest(restTargetOf(n));
      const res = await rest.get<Record<string, unknown>>('/system/resource');
      const version = text(res.version);
      if (parseVersion(version)?.major !== parseVersion(run.targetVersion)?.major) return void (await this.fail(run, item, `Router is on ${version || 'an unknown version'}: a major change needs a technician`));
      if (sameVersion(version, run.targetVersion)) {
        await this.setItem(run.tenantId, item.id, { status: 'done', step: `Already on ${run.targetVersion}`, finishedAt: new Date() });
        return;
      }
      const free = num(res['free-hdd-space']);
      if (Number.isFinite(free) && free < MIN_FREE_HDD) return void (await this.fail(run, item, `Only ${mb(free)} free; RouterOS needs about ${mb(MIN_FREE_HDD)} to download the update`));

      await this.setItem(run.tenantId, item.id, { step: 'Saving a configuration export' });
      await rest.post('/export', { file: BACKUP_NAME });
      await rest.post('/system/package/update/set', { channel: run.channel });
      await this.setItem(run.tenantId, item.id, { step: 'Checking for updates' });
      await this.checkForUpdates(rest);
      const upd = await rest.get<Record<string, unknown>>('/system/package/update');
      const latest = text(upd['latest-version']);
      if (!sameVersion(latest, run.targetVersion)) {
        return void (await this.fail(run, item, latest ? `The ${run.channel} channel now offers ${latest}, not ${run.targetVersion}. Start a new rollout.` : 'The router could not reach MikroTik to check for updates'));
      }
      await this.setItem(run.tenantId, item.id, { step: `Installing ${run.targetVersion}; the router restarts` });
      try {
        await rest.post('/system/package/update/install', {});
      } catch (err) {
        // The router drops the connection as it restarts; only a refusal (4xx) is a real failure.
        if (err instanceof RouterError && err.permanent) throw err;
      }
      await this.setItem(run.tenantId, item.id, {
        status: 'rebooting',
        fromVersion: version.split(' ')[0],
        step: 'Restarting on the new version',
        deadlineAt: new Date(Date.now() + env.ROUTER_UPDATE_TIMEOUT_MIN * 60_000),
      });
    } catch (err) {
      await this.fail(run, item, err instanceof RouterError ? err.message : (err as Error).message);
    }
  }

  /** `check-for-updates` streams progress unless told to run once; older builds reject `once`. */
  private async checkForUpdates(rest: MikrotikRest) {
    try {
      await rest.post('/system/package/update/check-for-updates', { once: '' });
    } catch (err) {
      if (err instanceof RouterError && /unknown parameter|once/i.test(err.message)) await rest.post('/system/package/update/check-for-updates', {});
      else throw err;
    }
  }

  /** Watch an installing router come back: new version on the heartbeat, then firmware. */
  private async advance(run: RunRow, item: ItemRow) {
    const n = await this.nas(run.tenantId, item.nasId);
    const now = Date.now();
    const back = !!n.lastHeartbeatAt && !!item.startedAt && n.lastHeartbeatAt > item.startedAt && now - n.lastHeartbeatAt.getTime() < ONLINE_WITHIN_MS;
    const late = !!item.deadlineAt && now > item.deadlineAt.getTime();
    try {
      if (item.status === 'rebooting') {
        if (back && sameVersion(n.routerOsVersion, item.toVersion)) {
          if (!run.upgradeFirmware) return void (await this.finish(item, `Now on ${item.toVersion}`));
          const rb = await this.adapters
            .rest(restTargetOf(n))
            .get<Record<string, unknown>>('/system/routerboard')
            .catch(() => null);
          const cur = text(rb?.['current-firmware']);
          const up = text(rb?.['upgrade-firmware']);
          if (!rb || !cur || !up || cur === up) return void (await this.finish(item, `Now on ${item.toVersion}`));
          const rest = this.adapters.rest(restTargetOf(n));
          await rest.post('/system/routerboard/upgrade', {});
          try {
            await rest.post('/system/reboot', {});
          } catch (err) {
            if (err instanceof RouterError && err.permanent) throw err;
          }
          await this.setItem(run.tenantId, item.id, {
            status: 'firmware',
            firmwareFrom: cur,
            firmwareTo: up,
            step: `Firmware ${cur} → ${up}; restarting`,
            deadlineAt: new Date(now + env.ROUTER_UPDATE_TIMEOUT_MIN * 60_000),
          });
          return;
        }
        if (late) await this.fail(run, item, back ? `Came back on ${n.routerOsVersion ?? 'an unknown version'}, not ${item.toVersion}` : `Did not come back within ${env.ROUTER_UPDATE_TIMEOUT_MIN} minutes`);
        return;
      }
      if (item.status === 'firmware') {
        const rb = back
          ? await this.adapters
              .rest(restTargetOf(n))
              .get<Record<string, unknown>>('/system/routerboard')
              .catch(() => null)
          : null;
        if (rb && text(rb['current-firmware']) === item.firmwareTo) return void (await this.finish(item, `Now on ${item.toVersion}, firmware ${item.firmwareTo}`));
        if (late) await this.fail(run, item, `Firmware did not reach ${item.firmwareTo} within ${env.ROUTER_UPDATE_TIMEOUT_MIN} minutes`);
      }
    } catch (err) {
      await this.fail(run, item, err instanceof RouterError ? err.message : (err as Error).message);
    }
  }

  private finish(item: ItemRow, step: string) {
    return this.setItem(item.tenantId, item.id, { status: 'done', step, finishedAt: new Date(), deadlineAt: null }, [...ACTIVE_UPDATE_ITEM]);
  }

  // ---------------------------------------------------------------- notify

  /** New security release: tell each ISP owner whose routers on that channel are behind, once. */
  async alertSecurity(fresh: { channel: RouterOsChannel; version: string; security: boolean }[]) {
    for (const f of fresh.filter((x) => x.security)) {
      const affected = await this.db.asSystem((tx) =>
        tx
          .select({ tenantId: nasDevices.tenantId, version: nasDevices.routerOsVersion, channel: sql<string | null>`${nasDevices.facts}->>'updateChannel'`, pref: sql<string>`${tenantSettings.routerUpdatePrefs}->>'channel'`, email: tenants.ownerEmail, slug: tenants.slug })
          .from(nasDevices)
          .innerJoin(tenants, eq(tenants.id, nasDevices.tenantId))
          .leftJoin(tenantSettings, eq(tenantSettings.tenantId, nasDevices.tenantId)),
      );
      const byTenant = new Map<string, { email: string; slug: string; n: number }>();
      for (const r of affected) {
        if ((r.channel ?? r.pref ?? 'stable') !== f.channel) continue;
        const v = parseVersion(r.version);
        if (!v || v.major !== parseVersion(f.version)?.major || compareVersions(r.version, f.version) >= 0) continue;
        const t = byTenant.get(r.tenantId) ?? { email: r.email, slug: r.slug, n: 0 };
        t.n += 1;
        byTenant.set(r.tenantId, t);
      }
      for (const [tenantId, t] of byTenant) {
        await this.messaging
          .queueEmail(
            {
              to: t.email,
              subject: `Security update for ${t.n} router${t.n === 1 ? '' : 's'}: RouterOS ${f.version}`,
              text: `MikroTik released RouterOS ${f.version} (${f.channel}) with security fixes. ${t.n} of your routers ${t.n === 1 ? 'is' : 'are'} on an older version.\n\nSchedule the update (canary first, in your maintenance window): ${tenantUrl(t.slug, '/admin/router-updates')}`,
            },
            `ros-sec:${tenantId}:${f.channel}:${f.version}`,
            { tenantId, messageClass: 'staff', brand: 'netport' },
          )
          .catch((err) => this.logger.error({ err, tenantId }, 'Security alert failed'));
      }
    }
  }
}
