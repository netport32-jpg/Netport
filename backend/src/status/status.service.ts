import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { incidents, platformStatusPosts, sites, tenantBranding, tenantSettings, type StatusComponent, type StatusPagePrefs, type StatusSeverity } from '../database/schema';
import { defaultPublicMessage } from '../incidents/incident-rules';
import { HubClient } from '../network/hub.client';
import type { PublicTenant } from '../tenancy/tenant-resolver.service';

const DAY = 86_400_000;
const PLATFORM_HISTORY_DAYS = 90;
const HUB_CHECK_TTL_MS = 60_000;

export type SiteState = 'ok' | 'problem';

const toPost = (p: typeof platformStatusPosts.$inferSelect) => ({
  id: p.id,
  title: p.title,
  body: p.body,
  severity: p.severity,
  components: p.components,
  startsAt: p.startsAt.toISOString(),
  resolvedAt: p.resolvedAt?.toISOString() ?? null,
  resolution: p.resolution,
});

/** Public status pages (§8.2): one per ISP that turns it on, one for NetPort itself. */
@Injectable()
export class StatusService {
  private hubs: { at: number; ok: boolean | null } | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly hub: HubClient,
  ) {}

  // ---------------------------------------------------------------- ISP page

  async settings(tenantId: string): Promise<StatusPagePrefs> {
    const [s] = await this.db.withTenant(tenantId, (tx) => tx.select({ p: tenantSettings.statusPage }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)));
    if (!s) throw notFound('Settings');
    return s.p;
  }

  async saveSettings(tenantId: string, p: StatusPagePrefs): Promise<StatusPagePrefs> {
    await this.db.withTenant(tenantId, (tx) => tx.update(tenantSettings).set({ statusPage: p }).where(eq(tenantSettings.tenantId, tenantId)));
    return p;
  }

  /** Confirmed, customer-facing incidents only. Never internal titles, router names or root causes. */
  async ispPage(t: PublicTenant) {
    return this.db.withTenant(t.id, async (tx) => {
      const [s] = await tx.select({ p: tenantSettings.statusPage, tz: tenantSettings.timezone }).from(tenantSettings).where(eq(tenantSettings.tenantId, t.id));
      if (!s?.p.enabled || t.status === 'suspended' || t.status === 'purge_scheduled') throw notFound('Status page', 'STATUS_PAGE_OFF');
      const [b] = await tx.select().from(tenantBranding).where(eq(tenantBranding.tenantId, t.id));
      const places = await tx.select({ id: sites.id, name: sites.name }).from(sites).orderBy(asc(sites.name));
      const since = new Date(Date.now() - s.p.historyDays * DAY);
      const rows = await tx
        .select()
        .from(incidents)
        .where(and(eq(incidents.customerImpact, true), isNotNull(incidents.confirmedAt), or(isNull(incidents.resolvedAt), gte(incidents.startedAt, since))))
        .orderBy(desc(incidents.startedAt))
        .limit(200);
      const nameOf = new Map(places.map((p) => [p.id, p.name]));
      const list = rows.map((i) => {
        const place = i.siteId ? (nameOf.get(i.siteId) ?? null) : null;
        return {
          id: i.id,
          place,
          siteId: i.siteId,
          resolved: i.status === 'resolved',
          message: i.status === 'resolved' ? null : (i.publicMessage ?? defaultPublicMessage({ place, startedAt: i.startedAt, eta: i.eta })),
          startedAt: i.startedAt.toISOString(),
          resolvedAt: i.resolvedAt?.toISOString() ?? null,
          eta: i.status === 'resolved' ? null : (i.eta?.toISOString() ?? null),
          minutes: Math.max(1, Math.round(((i.resolvedAt ?? new Date()).getTime() - i.startedAt.getTime()) / 60_000)),
        };
      });
      const open = list.filter((i) => !i.resolved);
      return {
        isp: { name: b?.appName || t.name, logoUrl: b?.logoUrl || null, primaryColor: b?.primaryColor || null, supportPhone: b?.supportPhone || null, whatsappNumber: b?.whatsappNumber || null },
        state: (open.length ? 'problem' : 'ok'),
        sites: places.map((p) => ({ name: p.name, state: (open.some((i) => i.siteId === p.id || (!i.siteId && !i.place)) ? 'problem' : 'ok') })),
        open: open.map(({ siteId: _s, ...i }) => i),
        history: list.filter((i) => i.resolved).map(({ siteId: _s, ...i }) => i),
        historyDays: s.p.historyDays,
        checkedAt: new Date().toISOString(),
      };
    });
  }

  // ---------------------------------------------------------------- NetPort page

  /** Cached: a public page must not be able to make us hammer the hubs. */
  private async hubsOk(): Promise<boolean | null> {
    if (this.hubs && Date.now() - this.hubs.at < HUB_CHECK_TTL_MS) return this.hubs.ok;
    const list = await this.hub.health();
    // Routers fail over, so logins work while any hub answers.
    const ok = list.length ? list.some((h) => h.ok) : null;
    this.hubs = { at: Date.now(), ok };
    return ok;
  }

  async platformPage() {
    const now = new Date();
    const posts = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(platformStatusPosts)
        .where(or(isNull(platformStatusPosts.resolvedAt), gte(platformStatusPosts.startsAt, new Date(now.getTime() - PLATFORM_HISTORY_DAYS * DAY))))
        .orderBy(desc(platformStatusPosts.startsAt))
        .limit(100),
    );
    const open = posts.filter((p) => !p.resolvedAt);
    const started = open.filter((p) => p.startsAt <= now);
    const hubs = await this.hubsOk().catch(() => null);
    const stateOf = (c: StatusComponent): 'ok' | StatusSeverity => {
      const hits = started.filter((p) => (p.components).includes(c)).map((p) => p.severity);
      if (c === 'routers' && hubs === false) return 'major';
      return hits.includes('major') ? 'major' : hits.includes('minor') ? 'minor' : hits.includes('maintenance') ? 'maintenance' : 'ok';
    };
    const components = (['app', 'payments', 'routers', 'messages'] as const).map((key) => ({ key, state: stateOf(key) }));
    return {
      state: components.some((c) => c.state === 'major') ? 'major' : components.some((c) => c.state === 'minor') ? 'minor' : components.some((c) => c.state === 'maintenance') ? 'maintenance' : 'ok',
      components,
      open: started.map(toPost),
      planned: open.filter((p) => p.startsAt > now).map(toPost),
      history: posts.filter((p) => p.resolvedAt).map(toPost),
      historyDays: PLATFORM_HISTORY_DAYS,
      checkedAt: now.toISOString(),
    };
  }

  async listPosts() {
    const rows = await this.db.asSystem((tx) => tx.select().from(platformStatusPosts).orderBy(sql`${platformStatusPosts.resolvedAt} is not null`, desc(platformStatusPosts.startsAt)).limit(200));
    return rows.map(toPost);
  }

  async createPost(by: string, p: { title: string; body: string; severity: StatusSeverity; components: StatusComponent[]; startsAt?: string }) {
    const [row] = await this.db.asSystem((tx) =>
      tx.insert(platformStatusPosts).values({ title: p.title, body: p.body, severity: p.severity, components: p.components, startsAt: p.startsAt ? new Date(p.startsAt) : new Date(), createdById: by }).returning(),
    );
    return toPost(row);
  }

  async updatePost(id: string, p: { title?: string; body?: string; severity?: StatusSeverity; components?: StatusComponent[]; resolved?: boolean; resolution?: string | null }) {
    const { resolved, ...rest } = p;
    const [row] = await this.db.asSystem((tx) =>
      tx
        .update(platformStatusPosts)
        .set({ ...rest, ...(resolved === undefined ? {} : { resolvedAt: resolved ? sql`coalesce(${platformStatusPosts.resolvedAt}, now())` : null }), updatedAt: new Date() })
        .where(inArray(platformStatusPosts.id, [id]))
        .returning(),
    );
    if (!row) throw notFound('Status notice');
    return toPost(row);
  }
}
