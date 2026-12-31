import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { AlertsService } from '../alerts/alerts.service';
import { badRequest, notFound, unprocessable } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { nasDevices, routerCredentials, routerHubs, routerIdentityDaily, routerIdentitySettings, tenants, type RouterIdentityMode } from '../database/schema';
import { hubName, hubUrls } from '../network/hub-routes';
import { RouterKeysService } from '../network/router-keys.service';
import { judge, type IdentityVerdict, type KnownRouter } from './router-identity';

const DAY = 86_400_000;
const WATCH_DAYS = 7;
const FRESH_REPORT_MS = 30 * 60_000;
/** An ISP that went back to watch-only should not stay there. */
const BACK_TO_WATCH_MS = 72 * 3_600_000;
const FLUSH_MS = 30_000;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

export interface RadiusNas extends KnownRouter {
  tenantId: string;
  mode: string;
  name: string;
  radiusSecretEnc: string | null;
  /** Set when this address belongs to a new set of keys that is not in use yet. */
  pendingSet: string | null;
}

interface Counts {
  tenantId: string;
  matched: number;
  unknown_address: number;
  other_router: number;
  missing: number;
  refused: number;
  claimed: string | null;
}

/** How one router's key compares with what the hubs hold. */
export type RouterKeyState = 'match' | 'never_connected' | 'missing_on_hub' | 'different' | 'duplicate' | 'blocked' | 'not_checked' | 'no_key';

@Injectable()
export class RouterIdentityService implements OnModuleDestroy {
  private readonly logger = new Logger(RouterIdentityService.name);
  private counts = new Map<string, Counts>();
  private readonly toldAt = new Map<string, number>();
  private readonly timer = setInterval(() => void this.flush(), FLUSH_MS).unref();

  constructor(
    private readonly db: DatabaseService,
    private readonly keys: RouterKeysService,
    private readonly alerts: AlertsService,
  ) {}

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.flush();
  }

  // ---------------------------------------------------------------- every request from a hub

  /** Who sent each request, in one lookup for a whole batch. Undefined = treat as an unknown router. */
  async identify(requests: { claimed?: string; proven?: string }[]): Promise<{ nas: RadiusNas | undefined; refused: boolean }[]> {
    const ips = [...new Set(requests.flatMap((r) => [r.claimed, r.proven]).filter((ip): ip is string => !!ip && IPV4.test(ip)))];
    const byIp = await this.routersAt(ips);
    const promoted = new Set<string>();
    return requests.map(({ claimed, proven }) => {
      const provenBy = proven ? byIp.get(proven) : undefined;
      const j = judge({ claimed, provenBy, claimedBy: claimed ? byIp.get(claimed) : undefined });
      if (j.about) this.note(j.about, j.verdict, j.refused, claimed);
      // Only a router that holds the new private key can speak from the new address.
      if (provenBy?.pendingSet && !promoted.has(provenBy.pendingSet)) {
        promoted.add(provenBy.pendingSet);
        void this.keys.promote(provenBy.pendingSet).catch((err: Error) => this.logger.warn({ nasId: provenBy.id, err: err.message }, 'Could not finish a key change'));
      }
      return { nas: j.nas, refused: j.refused };
    });
  }

  private async routersAt(ips: string[]): Promise<Map<string, RadiusNas>> {
    if (!ips.length) return new Map();
    const list = sql.join(ips.map((ip) => sql`${ip}`), sql`, `);
    const res = await this.db.asSystem((tx) =>
      tx.execute<{ ip: string; id: string; tenant_id: string; mode: string; name: string; secret: string | null; blocked: boolean; pending: string | null; enforce: boolean }>(sql`
        select a.ip, n.id, n.tenant_id, n.mode, n.name, a.secret, n.blocked_at is not null as blocked, a.pending, coalesce(s.mode = 'enforce', false) as enforce
        from (
          select id as nas_id, tunnel_ip as ip, radius_secret_enc as secret, null::uuid as pending from ${nasDevices} where tunnel_ip in (${list})
          union all
          -- Keys being changed: the new set and the old one both speak for the same router.
          select nas_id, tunnel_ip, radius_secret_enc, case when status = 'pending' then id end from ${routerCredentials}
          where tunnel_ip in (${list}) and status in ('pending', 'retiring') and nas_id is not null and (ends_at is null or ends_at > now())
        ) a
        join ${nasDevices} n on n.id = a.nas_id
        left join ${routerIdentitySettings} s on s.tenant_id = n.tenant_id`),
    );
    return new Map(res.rows.map((r) => [r.ip, { id: r.id, tenantId: r.tenant_id, mode: r.mode, name: r.name, radiusSecretEnc: r.secret, blocked: r.blocked, enforce: r.enforce, pendingSet: r.pending }]));
  }

  private note(nas: RadiusNas, verdict: IdentityVerdict, refused: boolean, claimed: string | undefined) {
    const key = `${nas.id}\n${new Date().toISOString().slice(0, 10)}`;
    const c = this.counts.get(key) ?? { tenantId: nas.tenantId, matched: 0, unknown_address: 0, other_router: 0, missing: 0, refused: 0, claimed: null };
    c[verdict]++;
    if (refused) c.refused++;
    if (verdict === 'unknown_address' || verdict === 'other_router') c.claimed = claimed?.slice(0, 45) ?? null;
    this.counts.set(key, c);
    const wrongSetting = nas.enforce && verdict === 'unknown_address';
    if (!refused && !wrongSetting) return;
    // One alert a minute at most: a router can send hundreds of requests a second.
    const told = `${nas.id}:${verdict}`;
    if (Date.now() - (this.toldAt.get(told) ?? 0) < 60_000) return;
    this.toldAt.set(told, Date.now());
    if (wrongSetting) {
      void this.alerts.notify({
        kind: `router.wrong_address:${nas.id}`,
        title: `Router "${nas.name}" gives an address NetPort does not know`,
        body: 'It was accepted, because the hub proved which router it is. Correct the RADIUS source address on that router.',
        severity: 'warning',
        tenantId: nas.tenantId,
        metadata: { nasId: nas.id, claimed },
      });
      return;
    }
    const other = verdict === 'other_router';
    void this.alerts
      .notify({
        kind: `${other ? 'router.false_identity' : 'router.no_proof'}:${nas.id}`,
        title: other ? `Router "${nas.name}" gave another router's address and was refused` : `Requests naming router "${nas.name}" came without proof and were refused`,
        body: other
          ? "The hub proved which router sent the requests, and the address inside them belongs to another one. Check that router's RADIUS source address, and that the router is still in the right hands."
          : 'The hub did not say which router sent them. Check that every hub runs the current version; until then put this ISP back on watch-only.',
        severity: 'critical',
        tenantId: nas.tenantId,
        metadata: { nasId: nas.id, claimed },
      })
      .catch((err: Error) => this.logger.error({ err: err.message }, 'Alert failed'));
  }

  /** Counts are gathered in memory: a write per request would double the work of every sign-in. */
  async flush(): Promise<void> {
    if (!this.counts.size) return;
    const batch = this.counts;
    this.counts = new Map();
    const rows = [...batch].map(([key, c]) => {
      const [nas, day] = key.split('\n');
      return { nas, day, ...c };
    });
    try {
      await this.db.asSystem((tx) =>
        tx.execute(sql`
          insert into ${routerIdentityDaily} (nas_id, day, tenant_id, matched, unknown_address, other_router, missing, refused, last_claimed)
          select r.nas, r.day, n.tenant_id, r.matched, r.unknown_address, r.other_router, r.missing, r.refused, r.claimed
          from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
            as r(nas uuid, day date, matched bigint, unknown_address bigint, other_router bigint, missing bigint, refused bigint, claimed text)
          join ${nasDevices} n on n.id = r.nas
          order by r.nas, r.day
          on conflict (nas_id, day) do update set
            matched = router_identity_daily.matched + excluded.matched,
            unknown_address = router_identity_daily.unknown_address + excluded.unknown_address,
            other_router = router_identity_daily.other_router + excluded.other_router,
            missing = router_identity_daily.missing + excluded.missing,
            refused = router_identity_daily.refused + excluded.refused,
            last_claimed = coalesce(excluded.last_claimed, router_identity_daily.last_claimed),
            updated_at = now()`),
      );
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'Could not save the router watch counts');
      for (const [key, c] of batch) {
        const now = this.counts.get(key);
        if (!now) this.counts.set(key, c);
        else for (const k of ['matched', 'unknown_address', 'other_router', 'missing', 'refused'] as const) now[k] += c[k];
      }
    }
  }

  // ---------------------------------------------------------------- reports

  private async hubs() {
    const rows = new Map((await this.db.asSystem((tx) => tx.select().from(routerHubs))).map((h) => [h.name, h]));
    return [...new Set(hubUrls().map(hubName))].map((name) => {
      const h = rows.get(name);
      return { name, fresh: !!h?.reportedAt && Date.now() - h.reportedAt.getTime() < FRESH_REPORT_MS, row: h };
    });
  }

  /** What NetPort and the hubs say about each router. One ISP's routers, or all. */
  private async routers(tenantId?: string) {
    await this.flush();
    const hubs = await this.hubs();
    const since = new Date(Date.now() - (WATCH_DAYS - 1) * DAY).toISOString().slice(0, 10);
    return this.db.asSystem(async (tx) => {
      const list = await tx
        .select()
        .from(nasDevices)
        .where(and(isNotNull(nasDevices.tunnelIp), tenantId ? eq(nasDevices.tenantId, tenantId) : undefined))
        .orderBy(nasDevices.name);
      const sets = await tx.select().from(routerCredentials).where(tenantId ? eq(routerCredentials.tenantId, tenantId) : undefined);
      const days = await tx
        .select({
          nasId: routerIdentityDaily.nasId,
          matched: sql<number>`sum(${routerIdentityDaily.matched})::float8`,
          unknownAddress: sql<number>`sum(${routerIdentityDaily.unknownAddress})::float8`,
          otherRouter: sql<number>`sum(${routerIdentityDaily.otherRouter})::float8`,
          missing: sql<number>`sum(${routerIdentityDaily.missing})::float8`,
          refused: sql<number>`sum(${routerIdentityDaily.refused})::float8`,
          lastClaimed: sql<string | null>`(array_agg(${routerIdentityDaily.lastClaimed} order by ${routerIdentityDaily.day} desc) filter (where ${routerIdentityDaily.lastClaimed} is not null))[1]`,
        })
        .from(routerIdentityDaily)
        .where(and(gte(routerIdentityDaily.day, since), tenantId ? eq(routerIdentityDaily.tenantId, tenantId) : undefined))
        .groupBy(routerIdentityDaily.nasId);
      const week = new Map(days.map((d) => [d.nasId, d]));
      const reports = hubs.filter((h) => h.fresh && h.row?.report).map((h) => ({ byKey: new Map(h.row!.report!.map((p) => [p.publicKey, p])), byIp: new Map(h.row!.report!.map((p) => [p.tunnelIp, p.publicKey])) }));
      return list.map((n) => {
        const own = sets.filter((s) => s.nasId === n.id);
        const active = own.find((s) => s.status === 'active');
        const next = own.find((s) => s.status === 'waiting' || s.status === 'pending');
        const old = own.find((s) => s.status === 'retiring');
        const ended = n.blockedAt ? own.filter((s) => s.status === 'cancelled' && s.publicKey && s.cancelledAt && s.cancelledAt >= n.blockedAt!) : [];
        const state = ((): RouterKeyState => {
          if (n.blockedAt) return 'blocked';
          if (!n.wgPublicKey) return 'no_key';
          if (active?.publicKey !== n.wgPublicKey) return 'duplicate';
          if (!reports.length) return 'not_checked';
          const found = reports.map((r) => {
            const at = r.byKey.get(n.wgPublicKey!);
            if (!at) return r.byIp.has(n.tunnelIp) ? 'different' : 'missing_on_hub';
            return at.tunnelIp === n.tunnelIp ? 'match' : 'different';
          });
          if (found.includes('different')) return 'different';
          if (found.includes('missing_on_hub')) return 'missing_on_hub';
          return active.provenAt ? 'match' : 'never_connected';
        })();
        const w = week.get(n.id);
        return {
          id: n.id,
          tenantId: n.tenantId,
          name: n.name,
          mode: n.mode,
          tunnelIp: n.tunnelIp,
          state,
          keyConfirmedAt: active?.provenAt?.toISOString() ?? null,
          needsNewKey: n.needsNewKey,
          change: next ? { state: next.status as 'waiting' | 'pending', startedAt: next.createdAt.toISOString() } : null,
          oldKeyEndsAt: old?.endsAt?.toISOString() ?? null,
          blocked: n.blockedAt
            ? { at: n.blockedAt.toISOString(), hubs: hubs.map((h) => ({ name: h.name, confirmed: ended.every((s) => s.hubsConfirmed.includes(h.name)) })) }
            : null,
          week: { matched: w?.matched ?? 0, unknownAddress: w?.unknownAddress ?? 0, otherRouter: w?.otherRouter ?? 0, missing: w?.missing ?? 0, refused: w?.refused ?? 0, lastClaimed: w?.lastClaimed ?? null },
          lastSeenAt: (n.lastHeartbeatAt ?? n.lastSeenAt)?.toISOString() ?? null,
        };
      });
    });
  }

  /** For an ISP's own router page. */
  async forTenant(tenantId: string) {
    const [settings] = await this.db.asSystem((tx) => tx.select().from(routerIdentitySettings).where(eq(routerIdentitySettings.tenantId, tenantId)));
    return { mode: settings?.mode ?? 'watch', routers: (await this.routers(tenantId)).map(({ tenantId: _t, ...r }) => r) };
  }

  /** For NetPort: every hub, every router that needs a look, and how ready each ISP is. */
  async overview() {
    const [hubs, routers, isps, settings] = [
      await this.hubs(),
      await this.routers(),
      await this.db.asSystem((tx) => tx.select({ id: tenants.id, name: tenants.name }).from(tenants).orderBy(tenants.name)),
      await this.db.asSystem((tx) => tx.select().from(routerIdentitySettings)),
    ];
    const byTenant = new Map(settings.map((s) => [s.tenantId, s]));
    const states: Partial<Record<RouterKeyState, number>> = {};
    for (const r of routers) states[r.state] = (states[r.state] ?? 0) + 1;
    return {
      hubs: hubs.map((h) => ({
        name: h.name,
        reportedAt: h.row?.reportedAt?.toISOString() ?? null,
        routers: h.row?.report?.length ?? null,
        listAppliedAt: h.row?.listAppliedAt?.toISOString() ?? null,
        cleanup: h.row?.cleanup ?? false,
        unknownKeys: h.row?.unknownKeys ?? [],
        confirmedKeys: h.row?.confirmedKeys ?? [],
        removedKeys: h.row?.removedKeys ?? [],
      })),
      states,
      routers: routers.filter((r) => r.state !== 'match' || r.week.otherRouter || r.week.unknownAddress || r.week.missing),
      isps: await Promise.all(
        isps
          .filter((t) => routers.some((r) => r.tenantId === t.id))
          .map(async (t) => {
            const s = byTenant.get(t.id);
            return {
              tenantId: t.id,
              name: t.name,
              mode: s?.mode ?? 'watch',
              changedAt: s?.changedAt.toISOString() ?? null,
              watchUntil: s?.watchUntil?.toISOString() ?? null,
              ...(await this.readiness(t.id, routers.filter((r) => r.tenantId === t.id))),
            };
          }),
      ),
    };
  }

  /** `blockers` stop enforcement; `notes` are for a person to decide. */
  private async readiness(tenantId: string, routers: Awaited<ReturnType<RouterIdentityService['routers']>>) {
    const blockers: string[] = [];
    const notes: string[] = [];
    const hubs = await this.hubs();
    if (!hubs.length) blockers.push('No hub is set up.');
    for (const h of hubs) {
      if (!h.fresh) blockers.push(`Hub ${h.name} has not sent a router report in the last 30 minutes. It may need an update.`);
      if (h.row?.unknownKeys.length) blockers.push(`Hub ${h.name} holds ${h.row.unknownKeys.length} key(s) NetPort does not know.`);
    }
    const [first] = await this.db.asSystem((tx) =>
      tx.select({ day: sql<string | null>`min(${routerIdentityDaily.day})::text` }).from(routerIdentityDaily).where(and(eq(routerIdentityDaily.tenantId, tenantId), sql`${routerIdentityDaily.matched} > 0`)),
    );
    if (!first.day || Date.parse(first.day) > Date.now() - WATCH_DAYS * DAY) blockers.push(`The watch period needs ${WATCH_DAYS} days with proven requests.`);
    const why: Partial<Record<RouterKeyState, string>> = {
      duplicate: 'has the same key as another router. Give it new keys.',
      different: 'has another key or address on a hub than in NetPort.',
      missing_on_hub: 'is missing on a hub.',
    };
    for (const r of routers) {
      const problem = why[r.state];
      if (problem) blockers.push(`${r.name} ${problem}`);
      if (r.mode !== 'radius' || r.state === 'blocked') continue;
      if (r.week.otherRouter) blockers.push(`${r.name} gave another router's address ${r.week.otherRouter} time(s) this week.`);
      if (r.week.missing) blockers.push(`${r.name} had ${r.week.missing} request(s) without proof this week.`);
      if (r.week.unknownAddress) notes.push(`${r.name} gives an address NetPort does not know (${r.week.lastClaimed}). It will work, but correct its RADIUS source address.`);
      const seen = r.lastSeenAt ? Date.now() - Date.parse(r.lastSeenAt) : Infinity;
      if (seen < WATCH_DAYS * DAY && !r.week.matched) blockers.push(`${r.name} is online, but no proven request came from it this week.`);
      if (seen >= WATCH_DAYS * DAY) notes.push(`${r.name} ${Number.isFinite(seen) ? 'was not seen for 7 days or more' : 'never connected'}. Ask whether it is still used.`);
    }
    return { blockers, notes };
  }

  // ---------------------------------------------------------------- NetPort's decisions

  async setMode(tenantId: string, mode: RouterIdentityMode, byId: string) {
    const [tenant] = await this.db.asSystem((tx) => tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)));
    if (!tenant) throw notFound('ISP', 'TENANT_NOT_FOUND');
    const [before] = await this.db.asSystem((tx) => tx.select().from(routerIdentitySettings).where(eq(routerIdentitySettings.tenantId, tenantId)));
    if ((before?.mode ?? 'watch') !== mode) {
      if (mode === 'enforce') {
        const { blockers } = await this.readiness(tenantId, await this.routers(tenantId));
        if (blockers.length) throw unprocessable('ROUTERS_NOT_READY', `Not ready yet: ${blockers[0]}`, { blockers });
      }
      const values = { mode, changedAt: new Date(), changedById: byId, watchUntil: mode === 'watch' ? new Date(Date.now() + BACK_TO_WATCH_MS) : null };
      await this.db.asSystem((tx) => tx.insert(routerIdentitySettings).values({ tenantId, ...values }).onConflictDoUpdate({ target: routerIdentitySettings.tenantId, set: values }));
    }
    return { tenantId, mode };
  }

  /** ISPs that went back to watch-only and stayed there too long. */
  async remindWatchOnly() {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ id: tenants.id, name: tenants.name })
        .from(routerIdentitySettings)
        .innerJoin(tenants, eq(tenants.id, routerIdentitySettings.tenantId))
        .where(and(eq(routerIdentitySettings.mode, 'watch'), sql`${routerIdentitySettings.watchUntil} < now()`)),
    );
    for (const t of rows) {
      await this.alerts.notify({
        kind: `router.watch_only:${t.id}`,
        title: `${t.name}: router proof has been off for more than 72 hours`,
        body: 'This ISP was put back on watch-only. Find the cause and switch enforcement on again.',
        severity: 'critical',
        tenantId: t.id,
      });
    }
  }

  async setCleanup(hub: string, cleanup: boolean) {
    this.assertHub(hub);
    await this.db.asSystem((tx) => tx.insert(routerHubs).values({ name: hub, cleanup }).onConflictDoUpdate({ target: routerHubs.name, set: { cleanup } }));
    return { hub, cleanup };
  }

  /** The very keys a person looked at. Only keys the hub reported as unknown can be confirmed. */
  async confirmRemoval(hub: string, publicKeys: string[]) {
    this.assertHub(hub);
    return this.db.asSystem(async (tx) => {
      const [row] = await tx.select().from(routerHubs).where(eq(routerHubs.name, hub)).for('update');
      const unknown = new Set(row?.unknownKeys.map((k) => k.publicKey));
      if (!publicKeys.every((k) => unknown.has(k))) throw badRequest('KEY_NOT_LISTED', 'One of these keys is not in the current list. Open the list again.');
      await tx.update(routerHubs).set({ confirmedKeys: publicKeys }).where(eq(routerHubs.name, hub));
      return { hub, confirmed: publicKeys.length };
    });
  }

  private assertHub(name: string) {
    if (!hubUrls().map(hubName).includes(name)) throw notFound('Hub', 'HUB_NOT_FOUND');
  }
}
