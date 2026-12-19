import { Injectable, Logger } from '@nestjs/common';
import { inArray, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { nasDevices, type WanStatus } from '../database/schema';
import {
  ABNORMAL_TERMINATE_CAUSES,
  HEARTBEAT_LOST_AFTER_MS,
  isSessionDrop,
  SESSION_DROP_MIN_COUNT,
  SESSION_DROP_WINDOW_MIN,
  SESSION_RECOVERY_SHARE,
} from './incident-rules';
import { IncidentsService, type Observation } from './incidents.service';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[]));
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'bigint' ? String(v) : '');
const num = (v: unknown) => Number(v ?? 0);

/** Tenants that switched automatic detection off are skipped in every query. */
const AUTO_ON = sql.raw(`coalesce((ts.incident_prefs->>'autoDetect')::boolean, true)`);

/**
 * Turns raw signals into incidents every minute (§8.2). Three detectors:
 *  1. heartbeat_lost: adopted routers silent for 2+ beats, grouped per site;
 *  2. session_drop: a burst of abnormal disconnects behind a router that is still reporting;
 *  3. wan_down: a WAN link reported down (the router is on its backup link; staff-only).
 * Each tick also checks open incidents and resolves those whose signal stayed healthy.
 * Queries are cross-tenant (system) and indexed; per-incident writes are tenant-scoped.
 */
@Injectable()
export class CorrelatorService {
  private readonly logger = new Logger(CorrelatorService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly incidents: IncidentsService,
  ) {}

  async tick() {
    const started = Date.now();
    const out = { heartbeat: 0, sessions: 0, wan: 0, cleared: 0 };
    for (const [name, fn] of [
      ['heartbeat', () => this.heartbeats(out)],
      ['sessions', () => this.sessionDrops(out)],
      ['wan', () => this.wanLinks(out)],
    ] as const) {
      try {
        await fn();
      } catch (err) {
        // One broken detector must not stop the others.
        this.logger.error({ err, detector: name }, 'Incident detector failed');
      }
    }
    if (out.heartbeat + out.sessions + out.wan + out.cleared) this.logger.log({ ...out, ms: Date.now() - started }, 'Correlator tick');
    return out;
  }

  private async observeAll(list: Observation[]) {
    for (const o of list) {
      try {
        await this.incidents.observe(o);
      } catch (err) {
        this.logger.error({ err, tenantId: o.tenantId, key: o.key }, 'Failed to record incident');
      }
    }
  }

  // ------------------------------------------------------------- 1. routers silent

  private async heartbeats(out: { heartbeat: number; cleared: number }) {
    const lostMs = HEARTBEAT_LOST_AFTER_MS;
    const lost = rowsOf(
      await this.db.asSystem((tx) =>
        tx.execute(sql`
          select n.id, n.tenant_id, n.site_id, n.name, s.name as site_name,
            (select count(*) from nas_devices n2 where n2.tenant_id = n.tenant_id and n2.site_id = n.site_id and n2.onboarding = 'adopted')::int as site_routers
          from nas_devices n
          join tenant_settings ts on ts.tenant_id = n.tenant_id
          left join sites s on s.id = n.site_id
          where n.onboarding = 'adopted'
            and n.last_heartbeat_at < now() - make_interval(secs => ${lostMs / 1000})
            and ${AUTO_ON}`),
      ),
    );
    const groups = new Map<string, Row[]>();
    for (const r of lost) {
      const key = `${str(r.tenant_id)}|${str(r.site_id) || str(r.id)}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const obs: Observation[] = [];
    for (const [key, rs] of groups) {
      const first = rs[0];
      const siteId = str(first.site_id) || null;
      const total = num(first.site_routers);
      const whole = !!siteId && rs.length >= total;
      const title = siteId
        ? whole
          ? `${str(first.site_name)}: ${total > 1 ? `all ${total} routers` : str(first.name)} not reporting`
          : `${str(first.site_name)}: ${rs.length} of ${total} routers not reporting (${rs.map((r) => str(r.name)).join(', ')})`
        : `${str(first.name)} not reporting`;
      obs.push({
        tenantId: str(first.tenant_id),
        signal: 'heartbeat_lost',
        key: key.split('|')[1],
        scope: whole ? 'site' : 'nas',
        siteId,
        nasIds: rs.map((r) => str(r.id)),
        title,
        customerImpact: true,
      });
    }
    await this.observeAll(obs);
    out.heartbeat = obs.length;

    // Clear: every router of the incident reporting again.
    for (const inc of await this.incidents.openAuto('heartbeat_lost')) {
      if (!inc.nasIds.length) continue;
      const cutoff = new Date(Date.now() - lostMs);
      const [r] = await this.db.asSystem((tx) =>
        tx
          .select({ fresh: sql<number>`count(*) filter (where ${nasDevices.lastHeartbeatAt} >= ${cutoff})::int`, total: sql<number>`count(*)::int` })
          .from(nasDevices)
          .where(inArray(nasDevices.id, inc.nasIds)),
      );
      if (r && num(r.fresh) === num(r.total)) {
        await this.incidents.observeClear(inc.tenantId, inc.id);
        out.cleared++;
      }
    }
  }

  // ------------------------------------------------------------- 2. sessions dropping

  private async sessionDrops(out: { sessions: number; cleared: number }) {
    const causes = sql.join(
      ABNORMAL_TERMINATE_CAUSES.map((c) => sql`${c}`),
      sql`, `,
    );
    const stats = rowsOf(
      await this.db.asSystem((tx) =>
        tx.execute(sql`
          select r.nas_id, r.tenant_id, n.name, n.site_id, s.name as site_name,
            count(*) filter (where r.started_at < now() - interval '10 minutes'
              and (r.stopped_at is null or r.stopped_at > now() - interval '10 minutes'))::int as baseline,
            count(*) filter (where r.stopped_at is null and r.updated_at > now() - interval '15 minutes')::int as active_now,
            count(distinct r.customer_id) filter (where r.stopped_at > now() - make_interval(mins => ${SESSION_DROP_WINDOW_MIN})
              and r.terminate_cause in (${causes}))::int as drops
          from radius_sessions r
          join nas_devices n on n.id = r.nas_id
          join tenant_settings ts on ts.tenant_id = r.tenant_id
          left join sites s on s.id = n.site_id
          where (r.stopped_at is null or r.stopped_at > now() - interval '30 minutes')
            and n.onboarding = 'adopted'
            and n.last_heartbeat_at >= now() - make_interval(secs => ${HEARTBEAT_LOST_AFTER_MS / 1000})
            and ${AUTO_ON}
          group by r.nas_id, r.tenant_id, n.name, n.site_id, s.name
          having count(*) filter (where r.stopped_at > now() - make_interval(mins => ${SESSION_DROP_WINDOW_MIN})) >= ${SESSION_DROP_MIN_COUNT}`),
      ),
    );
    const obs: Observation[] = [];
    for (const s of stats) {
      const m = { baseline: num(s.baseline), activeNow: num(s.active_now), drops: num(s.drops) };
      if (!isSessionDrop(m)) continue;
      const nasId = str(s.nas_id);
      const tenantId = str(s.tenant_id);
      // The customers who dropped and are not back.
      const dropped = rowsOf(
        await this.db.withTenant(tenantId, (tx) =>
          tx.execute(sql`
            select distinct r.customer_id from radius_sessions r
            where r.nas_id = ${nasId} and r.customer_id is not null
              and r.stopped_at > now() - make_interval(mins => ${SESSION_DROP_WINDOW_MIN})
              and r.terminate_cause in (${causes})
              and not exists (select 1 from radius_sessions l where l.customer_id = r.customer_id and l.stopped_at is null and l.updated_at > now() - interval '15 minutes')`),
        ),
      ).map((r) => str(r.customer_id));
      if (!dropped.length) continue;
      obs.push({
        tenantId,
        signal: 'session_drop',
        key: nasId,
        scope: 'node',
        siteId: str(s.site_id) || null,
        nasIds: [nasId],
        title: `${m.drops} customers dropped behind ${str(s.name)}${s.site_name ? ` (${str(s.site_name)})` : ''}: a sector, AP or fibre link may be down`,
        customerImpact: true,
        metrics: { baseline: m.baseline },
        customerIds: dropped,
      });
    }
    await this.observeAll(obs);
    out.sessions = obs.length;

    // Clear: most of the dropped customers are back online.
    for (const inc of await this.incidents.openAuto('session_drop')) {
      const [r] = rowsOf(
        await this.db.withTenant(inc.tenantId, (tx) =>
          tx.execute(sql`
            select count(*)::int as total,
              count(*) filter (where exists (select 1 from radius_sessions l where l.customer_id = a.customer_id and l.stopped_at is null and l.updated_at > now() - interval '15 minutes'))::int as back
            from incident_affected a where a.incident_id = ${inc.id}`),
        ),
      );
      if (r && num(r.total) > 0 && num(r.back) >= num(r.total) * SESSION_RECOVERY_SHARE) {
        await this.incidents.observeClear(inc.tenantId, inc.id);
        out.cleared++;
      }
    }
  }

  // ------------------------------------------------------------- 3. WAN links

  private async wanLinks(out: { wan: number; cleared: number }) {
    const latest = rowsOf(
      await this.db.asSystem((tx) =>
        tx.execute(sql`
          select distinct on (h.nas_id) h.nas_id, h.tenant_id, h.wan, n.name, n.site_id
          from router_heartbeats h
          join nas_devices n on n.id = h.nas_id
          join tenant_settings ts on ts.tenant_id = h.tenant_id
          where h.received_at > now() - make_interval(secs => ${HEARTBEAT_LOST_AFTER_MS / 1000}) and h.wan is not null and ${AUTO_ON}
          order by h.nas_id, h.received_at desc`),
      ),
    );
    const healthy = new Set<string>();
    const obs: Observation[] = [];
    for (const r of latest) {
      const links = (Array.isArray(r.wan) ? r.wan : []) as WanStatus[];
      const down = links.filter((l) => l && l.up === false).map((l) => String(l.name).slice(0, 40));
      if (!down.length) {
        healthy.add(str(r.nas_id));
        continue;
      }
      const up = links.length - down.length;
      obs.push({
        tenantId: str(r.tenant_id),
        signal: 'wan_down',
        key: str(r.nas_id),
        scope: 'uplink',
        siteId: str(r.site_id) || null,
        nasIds: [str(r.nas_id)],
        title: `${str(r.name)}: uplink ${down.join(', ')} down${up > 0 ? ' (running on backup link)' : ''}`,
        customerImpact: false,
        metrics: { links: down },
      });
    }
    await this.observeAll(obs);
    out.wan = obs.length;
    for (const inc of await this.incidents.openAuto('wan_down')) {
      if (inc.key && healthy.has(inc.key)) {
        await this.incidents.observeClear(inc.tenantId, inc.id);
        out.cleared++;
      }
    }
  }
}
