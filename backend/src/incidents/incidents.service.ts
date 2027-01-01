import { Injectable, Logger } from '@nestjs/common';
import { and, arrayOverlaps, count, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { badRequest, notFound } from '../common/errors';
import { nextTenantNumber } from '../common/numbering';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  DEFAULT_INCIDENT_PREFS,
  incidentAffected,
  incidentEvents,
  incidents,
  nasDevices,
  notifications,
  OPEN_INCIDENT_STATUSES,
  serviceAccounts,
  sites,
  staffRoleAssignments,
  staffRolePermissions,
  staffUsers,
  tenants,
  tenantSettings,
  ticketEvents,
  tickets,
  type IncidentEventType,
  type IncidentMetrics,
  type IncidentPrefs,
  type IncidentScope,
  type IncidentSeverity,
  type IncidentSignal,
  type IncidentStatus,
} from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { estimateSmsSegments } from '../messaging/sms-segments';
import { chunk } from '../marketing/segments';
import { ispName } from '../tenancy/isp-name';
import { tenantUrl } from '../tenancy/portal-url';
import {
  canMoveTo,
  CLEAR_AFTER_MS,
  CONFIRM_AFTER_MS,
  defaultPublicMessage,
  incidentRef,
  newTimeWords,
  REOPEN_WITHIN_MS,
  resolvedMessage,
  severityFor,
} from './incident-rules';

export type IncidentRow = typeof incidents.$inferSelect;
type Actor = { type: 'staff'; id: string } | { type: 'system' };
const SYSTEM: Actor = { type: 'system' };

/** What a detector saw this tick for one site/router. */
export interface Observation {
  tenantId: string;
  signal: Exclude<IncidentSignal, 'manual'>;
  key: string;
  scope: IncidentScope;
  siteId: string | null;
  nasIds: string[];
  title: string;
  customerImpact: boolean;
  metrics?: IncidentMetrics;
  /** Customers cut off; omit to use everyone with an account on `nasIds`. */
  customerIds?: string[];
}

export interface DeclareInput {
  title: string;
  siteId?: string | null;
  nasIds?: string[];
  publicMessage?: string | null;
  eta?: string | null;
  customerImpact?: boolean;
}

export interface IncidentPatch {
  status?: IncidentStatus;
  title?: string;
  publicMessage?: string | null;
  eta?: string | null;
  rootCause?: string | null;
  forceMajeure?: boolean;
}

const NOTIFY_BATCH = 1000;
const PAGE_FALLBACK_LIMIT = 3;


export function toIncidentDto(i: IncidentRow, extra: { siteName?: string | null } = {}) {
  return {
    id: i.id,
    number: i.number,
    ref: incidentRef(i.number),
    scope: i.scope,
    signal: i.signal,
    siteId: i.siteId,
    siteName: extra.siteName ?? null,
    nasIds: i.nasIds,
    title: i.title,
    status: i.status,
    severity: i.severity,
    customerImpact: i.customerImpact,
    affectedCount: i.affectedCount,
    publicMessage: i.publicMessage,
    eta: i.eta?.toISOString() ?? null,
    rootCause: i.rootCause,
    forceMajeure: i.forceMajeure,
    pauseSuspensions: i.pauseSuspensions,
    startedAt: i.startedAt.toISOString(),
    confirmedAt: i.confirmedAt?.toISOString() ?? null,
    resolvedAt: i.resolvedAt?.toISOString() ?? null,
    lastSignalAt: i.lastSignalAt?.toISOString() ?? null,
    pagedAt: i.pagedAt?.toISOString() ?? null,
    notifiedAt: i.notifiedAt?.toISOString() ?? null,
    resolvedBy: i.resolvedBy,
  };
}

/** Banner text for subscribers: never internal titles or root causes. */
export function publicNotice(i: IncidentRow, place: string | null) {
  return {
    ref: incidentRef(i.number),
    status: i.status,
    message: i.publicMessage ?? defaultPublicMessage({ place, startedAt: i.startedAt, eta: i.eta }),
    eta: i.eta?.toISOString() ?? null,
    startedAt: i.startedAt.toISOString(),
  };
}

/**
 * Incident lifecycle (§8.2): suspected → confirmed → mitigating → resolved. Confirmation pages the
 * on-call technician, tells affected subscribers once, and pulls their open tickets in; resolving
 * tells them it's fixed and closes those tickets. Every step is idempotent (dedupe keys, guarded
 * status updates), so a correlator tick that runs twice changes nothing the second time.
 */
/** Other modules react to the lifecycle without this module importing them (compensation, field jobs). */
export interface IncidentListener {
  onConfirmed?(i: IncidentRow): Promise<void>;
  onResolved?(i: IncidentRow): Promise<void>;
}

@Injectable()
export class IncidentsService {
  private readonly logger = new Logger(IncidentsService.name);
  private readonly listeners: IncidentListener[] = [];

  /** Called from a listener's onModuleInit. Listener failures are logged, never block the incident. */
  subscribe(l: IncidentListener) {
    this.listeners.push(l);
  }

  private async emit(event: keyof IncidentListener, i: IncidentRow) {
    for (const l of this.listeners) {
      const fn = l[event];
      if (fn) await fn.call(l, i).catch((err: unknown) => this.logger.error({ err, incident: i.id, event }, 'Incident listener failed'));
    }
  }

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
  ) {}

  async prefs(tx: Tx, tenantId: string): Promise<IncidentPrefs> {
    const [s] = await tx.select({ p: tenantSettings.incidentPrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return { ...DEFAULT_INCIDENT_PREFS, ...(s?.p ?? {}) };
  }

  private async event(tx: Tx, i: Pick<IncidentRow, 'id' | 'tenantId'>, type: IncidentEventType, actor: Actor, body?: string | null, data?: Record<string, unknown>) {
    await tx.insert(incidentEvents).values({
      tenantId: i.tenantId,
      incidentId: i.id,
      type,
      actorType: actor.type,
      actorId: actor.type === 'staff' ? actor.id : null,
      body: body ?? null,
      data: data ?? null,
    });
  }

  /** Customers with a service on these routers (the default affected set for a router/site outage). */
  private async customersOn(tx: Tx, nasIds: string[]): Promise<{ customerId: string; serviceAccountId: string; nasId: string }[]> {
    if (!nasIds.length) return [];
    const rows = await tx
      .selectDistinctOn([serviceAccounts.customerId], { customerId: serviceAccounts.customerId, serviceAccountId: serviceAccounts.id, nasId: serviceAccounts.nasId })
      .from(serviceAccounts)
      .innerJoin(customers, eq(customers.id, serviceAccounts.customerId))
      .where(and(inArray(serviceAccounts.nasId, nasIds), isNull(customers.deletedAt)));
    return rows;
  }

  /** Adds affected customers (never removes: someone cut off earlier in the incident stays counted). */
  private async addAffected(tx: Tx, i: IncidentRow, obs: { nasIds: string[]; customerIds?: string[] }): Promise<number> {
    let rows: { customerId: string; serviceAccountId: string | null; nasId: string | null }[];
    if (obs.customerIds) {
      rows = obs.customerIds.map((customerId) => ({ customerId, serviceAccountId: null, nasId: obs.nasIds[0] ?? null }));
    } else {
      rows = await this.customersOn(tx, obs.nasIds);
    }
    for (const part of chunk(rows, NOTIFY_BATCH)) {
      await tx
        .insert(incidentAffected)
        .values(part.map((r) => ({ incidentId: i.id, tenantId: i.tenantId, customerId: r.customerId, serviceAccountId: r.serviceAccountId, nasId: r.nasId })))
        .onConflictDoNothing();
    }
    const [{ n }] = await tx.select({ n: count() }).from(incidentAffected).where(eq(incidentAffected.incidentId, i.id));
    await tx
      .update(incidents)
      .set({ affectedCount: n, severity: severityFor(n, i.customerImpact, i.scope) })
      .where(eq(incidents.id, i.id));
    return n;
  }

  private nextNumber(tx: Tx, tenantId: string): Promise<number> {
    return nextTenantNumber(tx, incidents, tenantId, 'incident');
  }

  // ---------------------------------------------------------------- detection

  /** A detector saw the problem this tick: open, extend, reopen or confirm. Returns the incident id. */
  async observe(obs: Observation): Promise<string> {
    const now = new Date();
    const { incident, confirmNow } = await this.db.withTenant(obs.tenantId, async (tx) => {
      const [open] = await tx
        .select()
        .from(incidents)
        .where(and(eq(incidents.signal, obs.signal), eq(incidents.correlationKey, obs.key), ne(incidents.status, 'resolved')))
        .for('update');
      let row = open;
      if (row) {
        const nasIds = [...new Set([...row.nasIds, ...obs.nasIds])];
        const grew = nasIds.length !== row.nasIds.length;
        [row] = await tx
          .update(incidents)
          .set({ lastSignalAt: now, clearSince: null, nasIds, scope: obs.scope, title: obs.title, ...(obs.metrics ? { metrics: { ...row.metrics, ...obs.metrics } } : {}) })
          .where(eq(incidents.id, row.id))
          .returning();
        if (grew || obs.customerIds) await this.addAffected(tx, row, obs);
        if (grew) await this.event(tx, row, 'scope_changed', SYSTEM, `Now ${nasIds.length} router(s)`, { nasIds });
      } else {
        const [recent] = await tx
          .select()
          .from(incidents)
          .where(
            and(
              eq(incidents.signal, obs.signal),
              eq(incidents.correlationKey, obs.key),
              eq(incidents.status, 'resolved'),
              eq(incidents.resolvedBy, 'system'),
              gt(incidents.resolvedAt, new Date(now.getTime() - REOPEN_WITHIN_MS)),
            ),
          )
          .orderBy(desc(incidents.resolvedAt))
          .limit(1)
          .for('update');
        if (recent) {
          [row] = await tx
            .update(incidents)
            .set({ status: recent.confirmedAt ? 'confirmed' : 'suspected', resolvedAt: null, resolvedBy: null, resolvedNotifiedAt: null, lastSignalAt: now, clearSince: null, nasIds: [...new Set([...recent.nasIds, ...obs.nasIds])] })
            .where(eq(incidents.id, recent.id))
            .returning();
          await this.event(tx, row, 'reopened', SYSTEM, 'The problem came back');
          await this.addAffected(tx, row, obs);
        } else {
          const prefs = await this.prefs(tx, obs.tenantId);
          const number = await this.nextNumber(tx, obs.tenantId);
          const inserted = await tx
            .insert(incidents)
            .values({
              tenantId: obs.tenantId,
              number,
              scope: obs.scope,
              signal: obs.signal,
              correlationKey: obs.key,
              siteId: obs.siteId,
              nasIds: obs.nasIds,
              title: obs.title,
              status: 'suspected',
              customerImpact: obs.customerImpact,
              pauseSuspensions: prefs.pauseSuspensions && obs.customerImpact,
              metrics: obs.metrics ?? {},
              startedAt: now,
              lastSignalAt: now,
            })
            .onConflictDoNothing()
            .returning();
          if (!inserted[0]) {
            // Another worker opened it a moment ago.
            const [other] = await tx.select().from(incidents).where(and(eq(incidents.signal, obs.signal), eq(incidents.correlationKey, obs.key), ne(incidents.status, 'resolved')));
            return { incident: other, confirmNow: false };
          }
          row = inserted[0];
          await this.event(tx, row, 'detected', SYSTEM, obs.title, { signal: obs.signal });
          if (obs.customerImpact) await this.addAffected(tx, row, obs);
          await this.attachOpenTickets(tx, row, prefs);
        }
      }
      const confirmNow = row.status === 'suspected' && now.getTime() - row.startedAt.getTime() >= CONFIRM_AFTER_MS;
      return { incident: row, confirmNow };
    });
    if (confirmNow) await this.confirm(obs.tenantId, incident.id, SYSTEM);
    return incident.id;
  }

  /** The detector found this incident's signal healthy: resolve once it has stayed healthy long enough. */
  async observeClear(tenantId: string, id: string): Promise<void> {
    const now = new Date();
    const resolveNow = await this.db.withTenant(tenantId, async (tx) => {
      const [i] = await tx.select().from(incidents).where(and(eq(incidents.id, id), ne(incidents.status, 'resolved')));
      if (!i) return false;
      if (!i.clearSince) {
        await tx.update(incidents).set({ clearSince: now }).where(eq(incidents.id, id));
        return false;
      }
      return now.getTime() - i.clearSince.getTime() >= CLEAR_AFTER_MS;
    });
    if (resolveNow) await this.resolve(tenantId, id, SYSTEM, 'Signal healthy again');
  }

  /** Open automatic incidents, for detectors to check whether their signal cleared. */
  openAuto(signal: IncidentSignal) {
    return this.db.asSystem((tx) =>
      tx
        .select({ id: incidents.id, tenantId: incidents.tenantId, nasIds: incidents.nasIds, key: incidents.correlationKey, metrics: incidents.metrics, startedAt: incidents.startedAt })
        .from(incidents)
        .where(and(eq(incidents.signal, signal), inArray(incidents.status, [...OPEN_INCIDENT_STATUSES]))),
    );
  }

  // ---------------------------------------------------------------- transitions

  async confirm(tenantId: string, id: string, actor: Actor) {
    const confirmed = await this.db.withTenant(tenantId, async (tx) => {
      const [i] = await tx
        .update(incidents)
        .set({ status: 'confirmed', confirmedAt: new Date() })
        .where(and(eq(incidents.id, id), eq(incidents.status, 'suspected')))
        .returning();
      if (i) await this.event(tx, i, 'confirmed', actor);
      return i;
    });
    if (confirmed) await this.onConfirmed(confirmed);
  }

  /** Page, notify, attach tickets, per the tenant's switches. Each step is safe to repeat. */
  private async onConfirmed(i: IncidentRow) {
    const prefs = await this.db.withTenant(i.tenantId, (tx) => this.prefs(tx, i.tenantId));
    if (prefs.pageOnCall) await this.page(i.tenantId, i.id, SYSTEM).catch((err) => this.logger.error({ err, incident: i.id }, 'Paging failed'));
    if (i.customerImpact && (prefs.notifyInApp || prefs.notifySms)) {
      await this.notifyAffected(i.tenantId, i.id, { inApp: prefs.notifyInApp, sms: prefs.notifySms }, SYSTEM).catch((err) => this.logger.error({ err, incident: i.id }, 'Notifying affected failed'));
    }
    await this.emit('onConfirmed', i);
  }

  async resolve(tenantId: string, id: string, actor: Actor, note?: string) {
    const resolved = await this.db.withTenant(tenantId, async (tx) => {
      const now = new Date();
      const [i] = await tx
        .update(incidents)
        .set({ status: 'resolved', resolvedAt: now, resolvedBy: actor.type === 'staff' ? actor.id : 'system', clearSince: null })
        .where(and(eq(incidents.id, id), ne(incidents.status, 'resolved')))
        .returning();
      if (!i) return null;
      await this.event(tx, i, 'resolved', actor, note ?? null);
      // Tickets raised because of this outage close with it.
      const closed = await tx
        .update(tickets)
        .set({ status: 'resolved', resolvedAt: now })
        .where(and(eq(tickets.incidentId, i.id), inArray(tickets.status, ['open', 'in_progress'])))
        .returning({ id: tickets.id });
      if (closed.length) {
        await tx.insert(ticketEvents).values(
          closed.map((t) => ({ tenantId, ticketId: t.id, actorType: 'system' as const, type: 'status_changed' as const, body: `Resolved with outage ${incidentRef(i.number)}`, data: { to: 'resolved', incidentId: i.id } })),
        );
      }
      return i;
    });
    if (!resolved) return;
    if (resolved.customerImpact) await this.notifyResolved(resolved).catch((err) => this.logger.error({ err, incident: id }, 'Resolved notice failed'));
    if (resolved.pagedAt) await this.page(tenantId, id, SYSTEM, true).catch((err) => this.logger.error({ err, incident: id }, 'Resolved page failed'));
    await this.emit('onResolved', resolved);
  }

  // ---------------------------------------------------------------- tickets

  /** Open tickets from affected customers raised since the outage started join it. */
  private async attachOpenTickets(tx: Tx, i: IncidentRow, prefs: IncidentPrefs) {
    if (!prefs.attachTickets || !i.customerImpact) return;
    const linked = await tx
      .update(tickets)
      .set({ incidentId: i.id })
      .where(
        and(
          isNull(tickets.incidentId),
          inArray(tickets.status, ['open', 'in_progress']),
          gt(tickets.createdAt, new Date(i.startedAt.getTime() - 30 * 60_000)),
          inArray(tickets.customerId, tx.select({ id: incidentAffected.customerId }).from(incidentAffected).where(eq(incidentAffected.incidentId, i.id))),
        ),
      )
      .returning({ id: tickets.id });
    if (linked.length) await this.event(tx, i, 'tickets_linked', SYSTEM, `${linked.length} open ticket(s) joined this incident`, { count: linked.length });
  }

  /** For a new ticket: the open outage already covering this customer, if any (§8.2 step 4). */
  async openIncidentFor(tx: Tx, tenantId: string, customerId: string): Promise<IncidentRow | null> {
    const prefs = await this.prefs(tx, tenantId);
    if (!prefs.attachTickets) return null;
    const [row] = await tx
      .select({ i: incidents })
      .from(incidentAffected)
      .innerJoin(incidents, eq(incidents.id, incidentAffected.incidentId))
      .where(and(eq(incidentAffected.customerId, customerId), eq(incidents.customerImpact, true), inArray(incidents.status, [...OPEN_INCIDENT_STATUSES])))
      .orderBy(desc(incidents.startedAt))
      .limit(1);
    return row?.i ?? null;
  }

  // ---------------------------------------------------------------- messages

  private async place(tx: Tx, i: Pick<IncidentRow, 'siteId' | 'nasIds'>): Promise<string | null> {
    if (i.siteId) {
      const [s] = await tx.select({ name: sites.name }).from(sites).where(eq(sites.id, i.siteId));
      if (s) return s.name;
    }
    return null;
  }

  /** One at a time per ISP, so two outages confirmed together never both message the same customer. */
  private async noticeLock(tx: Tx, tenantId: string) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`outage-notices:${tenantId}`}, 0))`);
  }

  /** Messages sent before this was recorded per customer: read back from the notices themselves. */
  private async recordOldNotices(tx: Tx, i: IncidentRow) {
    if (!i.notifiedAt) return;
    await tx.execute(sql`
      update ${incidentAffected} ia set told_at = n.created_at,
        told_sms = exists (select 1 from ${incidentEvents} e where e.incident_id = ${i.id} and e.type = 'notified' and e.data ->> 'sms' = 'true')
      from ${notifications} n
      where ia.incident_id = ${i.id} and ia.told_at is null and n.customer_id = ia.customer_id and n.dedupe_key like ${`inc:${i.id}:open:%`}`);
  }

  /**
   * Who a message sent now would reach. New people hear that there is an outage, unless they already
   * know from another one that covers them too. Those who know hear again only when staff send a
   * changed expected time; who was told in the app alone, perhaps without internet to read it, can
   * still get the SMS once.
   */
  private async audience(tx: Tx, i: IncidentRow, actor: Actor) {
    const rows = await tx
      .select({
        id: customers.id,
        phone: customers.phone,
        toldAt: incidentAffected.toldAt,
        toldSms: incidentAffected.toldSms,
        // By another outage, also one that ended meanwhile ("restored" waits until this one is over
        // as well): null when not, else whether that was by SMS.
        elsewhere: sql<boolean | null>`(select bool_or(o.told_sms) from incident_affected o join incidents oi on oi.id = o.incident_id
          where o.customer_id = ${incidentAffected.customerId} and o.incident_id <> ${i.id} and o.told_at is not null and o.restored_at is null
            and (oi.status <> 'resolved' or oi.resolved_at >= ${i.startedAt}))`,
      })
      .from(incidentAffected)
      .innerJoin(customers, eq(customers.id, incidentAffected.customerId))
      .where(and(eq(incidentAffected.incidentId, i.id), isNull(customers.deletedAt)));
    const newTime = actor.type === 'staff' && !!i.eta && !!i.notifiedAt && i.eta.getTime() !== i.notifiedEta?.getTime();
    const fresh = rows.filter((r) => !r.toldAt && r.elsewhere === null);
    const again = newTime ? rows.filter((r) => r.toldAt) : [];
    const smsOnly = actor.type === 'staff' && !newTime ? rows.filter((r) => (r.toldAt ? !r.toldSms && !r.elsewhere : r.elsewhere === false)) : [];
    return { total: rows.length, fresh, again, smsOnly, elsewhere: rows.filter((r) => !r.toldAt && r.elsewhere !== null), alreadyTold: rows.filter((r) => r.toldAt).length };
  }

  private async openMessages(tx: Tx, i: IncidentRow) {
    const message = i.publicMessage ?? defaultPublicMessage({ place: await this.place(tx, i), startedAt: i.startedAt, eta: i.eta });
    return { message, update: i.publicMessage && i.eta ? `${message}${newTimeWords(i.eta)}` : message };
  }

  /** How many would be messaged, and the text, before staff send it. */
  async notifyEstimate(tenantId: string, id: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const i = await this.load(tx, id);
      await this.recordOldNotices(tx, i);
      const who = await this.audience(tx, i, { type: 'staff', id: '' });
      const texts = await this.openMessages(tx, i);
      const isp = await ispName(tx, tenantId);
      const message = who.again.length ? texts.update : texts.message;
      const sms = `${isp}: ${message}`;
      const per = estimateSmsSegments(sms).segments;
      const recipients = who.fresh.length + who.again.length;
      const bySms = recipients + who.smsOnly.length;
      return {
        recipients,
        smsOnly: who.smsOnly.length,
        update: who.again.length > 0,
        alreadyTold: who.alreadyTold - who.again.length,
        knowElsewhere: who.elsewhere.length,
        message,
        sms,
        segmentsPerMessage: per,
        totalSegments: per * bySms,
        ...(await this.messaging.smsCost(tenantId, 'lifecycle', per, bySms)),
      };
    });
  }

  /**
   * Tells affected subscribers (in-app and/or SMS): one message when the outage starts, another only
   * when staff send a changed expected time. Sending again reaches the people added since.
   */
  async notifyAffected(tenantId: string, id: string, channels: { inApp: boolean; sms: boolean }, actor: Actor) {
    const done = await this.db.withTenant(tenantId, async (tx) => {
      await this.noticeLock(tx, tenantId);
      const i = await this.load(tx, id);
      if (i.status === 'resolved') throw badRequest('INCIDENT_RESOLVED', 'This incident is resolved');
      if (!i.customerImpact) throw badRequest('INCIDENT_NO_IMPACT', 'No subscribers are affected by this incident');
      await this.recordOldNotices(tx, i);
      const who = await this.audience(tx, i, actor);
      const texts = await this.openMessages(tx, i);
      if (channels.sms && actor.type === 'staff') {
        // All of them or nobody; an automatic notice still reaches as many as the balance pays for.
        const text = who.again.length ? texts.update : texts.message;
        await this.messaging.mustAfford(tenantId, 'lifecycle', estimateSmsSegments(`${await ispName(tx, tenantId)}: ${text}`).segments, who.fresh.length + who.again.length + who.smsOnly.length);
      }
      const now = new Date();
      const start = who.fresh.map((c) => ({ ...c, body: texts.message }));
      const again = who.again.map((c) => ({ ...c, body: texts.update }));
      const sms = channels.sms ? who.smsOnly.map((c) => ({ ...c, body: texts.message, key: `${i.id}:open:sms:${c.id}` })) : [];
      const sent = [
        ...sms,
        ...(await this.deliver(tx, i, start, { title: 'Service interruption', tag: 'open:start' }, channels)),
        ...(await this.deliver(tx, i, again, { title: 'Service interruption: new time', tag: `open:${now.getTime()}` }, channels)),
      ];
      // Those who know from another outage count as told: they hear once that it is over.
      await this.markTold(tx, i, who.elsewhere.filter((c) => c.elsewhere).map((c) => c.id), { toldAt: now, toldSms: true });
      await this.markTold(tx, i, who.elsewhere.filter((c) => !c.elsewhere).map((c) => c.id), { toldAt: now });
      await this.markTold(tx, i, sms.map((c) => c.id), { toldSms: true });
      await this.markTold(tx, i, start.map((c) => c.id), { toldAt: now, toldSms: channels.sms });
      await this.markTold(tx, i, again.map((c) => c.id), { restoredAt: null, ...(channels.sms ? { toldSms: true } : {}) });
      await tx.update(incidents).set({ notifiedAt: now, notifiedEta: i.eta }).where(eq(incidents.id, id));
      await this.event(tx, i, 'notified', actor, again.length ? texts.update : texts.message, { recipients: sent.length, affected: who.total, newRecipients: start.length, inApp: channels.inApp, sms: channels.sms });
      return { i, sent, total: who.total, isp: await ispName(tx, tenantId) };
    });
    if (channels.sms) await this.queueNotices(done.i, done.isp, done.sent);
    return { recipients: done.total, sent: done.sent.length };
  }

  private async markTold(tx: Tx, i: IncidentRow, ids: string[], set: Partial<typeof incidentAffected.$inferInsert>) {
    for (const part of chunk(ids, NOTIFY_BATCH)) await tx.update(incidentAffected).set(set).where(and(eq(incidentAffected.incidentId, i.id), inArray(incidentAffected.customerId, part)));
  }

  /**
   * "It is fixed", once, to those who were told and are not caught in another outage that is still
   * open. They hear it when that one ends, also if nobody was messaged about that one.
   */
  private async notifyResolved(i: IncidentRow) {
    const prefs = await this.db.withTenant(i.tenantId, (tx) => this.prefs(tx, i.tenantId));
    const done = await this.db.withTenant(i.tenantId, async (tx) => {
      await this.noticeLock(tx, i.tenantId);
      await this.recordOldNotices(tx, i);
      const { rows } = await tx.execute(sql`
        select ia.customer_id as id, c.phone, min(oi.started_at) as since, bool_or(ia.told_sms) as by_sms
        from ${incidentAffected} ia
        join ${incidents} oi on oi.id = ia.incident_id
        join ${customers} c on c.id = ia.customer_id
        where ia.customer_id in (select m.customer_id from incident_affected m where m.incident_id = ${i.id})
          and ia.told_at is not null and ia.restored_at is null and c.deleted_at is null
          and oi.status = 'resolved' and oi.resolved_at >= ${i.startedAt}
          and not exists (select 1 from incident_affected s join incidents si on si.id = s.incident_id
            where s.customer_id = ia.customer_id and si.customer_impact and si.status <> 'resolved')
        group by ia.customer_id, c.phone`);
      const at = i.resolvedAt ?? new Date();
      const people = (rows as { id: string; phone: string; since: string | Date; by_sms: boolean }[]).map((r) => ({
        id: r.id,
        phone: r.phone,
        bySms: r.by_sms,
        body: resolvedMessage({ startedAt: new Date(r.since), resolvedAt: at }),
      }));
      if (people.length) {
        for (const part of chunk(people.map((p) => p.id), NOTIFY_BATCH)) {
          await tx
            .update(incidentAffected)
            .set({ restoredAt: at })
            .where(
              and(
                inArray(incidentAffected.customerId, part),
                isNotNull(incidentAffected.toldAt),
                isNull(incidentAffected.restoredAt),
                inArray(incidentAffected.incidentId, tx.select({ id: incidents.id }).from(incidents).where(and(eq(incidents.status, 'resolved'), gte(incidents.resolvedAt, i.startedAt)))),
              ),
            );
        }
      }
      const sent = await this.deliver(tx, i, people, { title: 'Service restored', tag: `resolved:${at.getTime()}` }, { inApp: true });
      await tx.update(incidents).set({ resolvedNotifiedAt: new Date() }).where(eq(incidents.id, i.id));
      if (sent.length) await this.event(tx, i, 'notified', SYSTEM, resolvedMessage({ startedAt: i.startedAt, resolvedAt: at }), { recipients: sent.length, resolved: true });
      return { sent, isp: await ispName(tx, i.tenantId) };
    });
    // Whoever heard about it by SMS has no internet to read the app with: the good news goes the same way.
    await this.queueNotices(i, done.isp, done.sent.filter((c) => prefs.notifySms || c.bySms));
  }

  /** Writes the notices in the app, each once. Returns the new ones: only those get an SMS. */
  private async deliver<T extends { id: string; phone: string; body: string }>(tx: Tx, i: IncidentRow, people: T[], m: { title: string; tag: string }, channels: { inApp: boolean }): Promise<(T & { key: string })[]> {
    const out: (T & { key: string })[] = [];
    for (const part of chunk(people, NOTIFY_BATCH)) {
      // The in-app row doubles as the "already told" marker, even when only SMS is on.
      const now = new Date();
      const inserted = await tx
        .insert(notifications)
        .values(
          part.map((c) => ({ tenantId: i.tenantId, customerId: c.id, type: 'outage' as const, title: m.title, body: c.body, href: '/app', dedupeKey: `inc:${i.id}:${m.tag}:${c.id}`, ...(channels.inApp ? {} : { inApp: false, readAt: now, pushedAt: now }) })),
        )
        .onConflictDoNothing()
        .returning({ customerId: notifications.customerId });
      const fresh = new Set(inserted.map((r) => r.customerId));
      for (const c of part) if (fresh.has(c.id)) out.push({ ...c, key: `${i.id}:${m.tag}:${c.id}` });
    }
    return out;
  }

  /** After the notices are saved. Outage news is never held back by quiet hours. */
  private async queueNotices(i: IncidentRow, isp: string, people: { id: string; phone: string; body: string; key: string }[]) {
    for (const c of people) {
      await this.messaging
        .queueSms(c.phone, `${isp}: ${c.body}`, { jobId: `incsms:${c.key}`, tenantId: i.tenantId, messageClass: 'lifecycle', relatedType: 'incident', relatedId: i.id, customerId: c.id })
        .catch((err) => this.logger.error({ err, incident: i.id }, 'Failed to queue outage SMS'));
    }
  }

  // ---------------------------------------------------------------- paging

  /** Who gets paged: the site's on-call, else the default on-call, else up to 3 network managers. */
  /** Who to send for this outage: the site's on-call, else the default on-call, else network managers. */
  async onCallFor(tx: Tx, i: Pick<IncidentRow, 'tenantId' | 'siteId'>): Promise<{ id: string; fullName: string; phone: string | null; email: string | null }[]> {
    const prefs = await this.prefs(tx, i.tenantId);
    const pick = async (id: string | null | undefined) => {
      if (!id) return [];
      return tx
        .select({ id: staffUsers.id, fullName: staffUsers.fullName, phone: staffUsers.phone, email: staffUsers.email })
        .from(staffUsers)
        .where(and(eq(staffUsers.id, id), eq(staffUsers.status, 'active')));
    };
    if (i.siteId) {
      const [s] = await tx.select({ onCall: sites.onCallStaffId }).from(sites).where(eq(sites.id, i.siteId));
      const r = await pick(s?.onCall);
      if (r.length) return r;
    }
    const d = await pick(prefs.defaultOnCallStaffId);
    if (d.length) return d;
    return tx
      .selectDistinct({ id: staffUsers.id, fullName: staffUsers.fullName, phone: staffUsers.phone, email: staffUsers.email })
      .from(staffUsers)
      .innerJoin(staffRoleAssignments, eq(staffRoleAssignments.staffId, staffUsers.id))
      .innerJoin(staffRolePermissions, eq(staffRolePermissions.roleId, staffRoleAssignments.roleId))
      .where(and(eq(staffUsers.status, 'active'), eq(staffRolePermissions.permissionCode, 'network.manage')))
      .limit(PAGE_FALLBACK_LIMIT);
  }

  /** SMS + email to on-call. Deduped per incident, recipient and occasion (open / resolved / manual re-page). */
  async page(tenantId: string, id: string, actor: Actor, resolved = false) {
    const { i, who, link, place } = await this.db.withTenant(tenantId, async (tx) => {
      const i = await this.load(tx, id);
      const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId));
      return { i, who: await this.onCallFor(tx, i), link: tenantUrl(t?.slug ?? '', `/admin/incidents/${i.id}`), place: await this.place(tx, i) };
    });
    if (!who.length) return { paged: 0 };
    const ref = incidentRef(i.number);
    const since = i.startedAt.toLocaleTimeString('en-KE', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit' });
    const text = resolved
      ? `${ref} resolved: ${i.title}. ${link}`
      : `${ref} ${i.severity.toUpperCase()}: ${i.title}${place ? ` (${place})` : ''} since ${since}. ${i.customerImpact ? `${i.affectedCount} customers affected. ` : ''}${link}`;
    const occasion = resolved ? 'resolved' : actor.type === 'staff' ? `manual-${Date.now()}` : 'open';
    for (const s of who) {
      if (s.phone) {
        await this.messaging
          .queueSms(s.phone, text, { jobId: `page:${i.id}:${occasion}:${s.id}`, tenantId, messageClass: 'staff', relatedType: 'incident', relatedId: i.id })
          .catch((err) => this.logger.error({ err, incident: i.id }, 'Failed to queue page SMS'));
      }
      if (s.email)
        await this.messaging
        .queueEmail({ to: s.email, subject: `${ref}: ${resolved ? 'resolved' : i.title}`, text: `${text}\n\nThis was sent because you are on call.` }, `page-email:${i.id}:${occasion}:${s.id}`, { tenantId, messageClass: 'staff', urgent: true })
        .catch((err) => this.logger.error({ err, incident: i.id }, 'Failed to queue page email'));
    }
    if (!resolved) {
      await this.db.withTenant(tenantId, async (tx) => {
        await tx.update(incidents).set({ pagedAt: new Date() }).where(eq(incidents.id, id));
        await this.event(tx, i, 'paged', actor, who.map((w) => w.fullName).join(', '), { staffIds: who.map((w) => w.id) });
      });
    }
    return { paged: who.length };
  }

  // ---------------------------------------------------------------- staff

  private async load(tx: Tx, id: string): Promise<IncidentRow> {
    const [i] = await tx.select().from(incidents).where(eq(incidents.id, id));
    if (!i) throw notFound('Incident', 'INCIDENT_NOT_FOUND');
    return i;
  }

  list(q: PageQuery & { status: 'open' | 'resolved' | 'all' }) {
    return this.db.tx(async (tx) => {
      const where =
        q.status === 'open' ? inArray(incidents.status, [...OPEN_INCIDENT_STATUSES]) : q.status === 'resolved' ? eq(incidents.status, 'resolved') : undefined;
      const [{ total }] = await tx.select({ total: count() }).from(incidents).where(where);
      const rows = await tx
        .select({ i: incidents, siteName: sites.name })
        .from(incidents)
        .leftJoin(sites, eq(sites.id, incidents.siteId))
        .where(where)
        .orderBy(sql`case when ${incidents.status} = 'resolved' then 1 else 0 end`, desc(incidents.startedAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => toIncidentDto(r.i, { siteName: r.siteName })),
        total,
        q,
      );
    });
  }

  detail(id: string) {
    return this.db.tx(async (tx) => {
      const i = await this.load(tx, id);
      const [site] = i.siteId ? await tx.select({ name: sites.name }).from(sites).where(eq(sites.id, i.siteId)) : [];
      const routers = i.nasIds.length
        ? await tx.select({ id: nasDevices.id, name: nasDevices.name, lastHeartbeatAt: nasDevices.lastHeartbeatAt }).from(nasDevices).where(inArray(nasDevices.id, i.nasIds))
        : [];
      const events = await tx
        .select({ e: incidentEvents, actorName: staffUsers.fullName })
        .from(incidentEvents)
        .leftJoin(staffUsers, eq(staffUsers.id, incidentEvents.actorId))
        .where(eq(incidentEvents.incidentId, id))
        .orderBy(desc(incidentEvents.createdAt))
        .limit(200);
      const [{ linked }] = await tx.select({ linked: count() }).from(tickets).where(eq(tickets.incidentId, id));
      const place = site?.name ?? null;
      return {
        ...toIncidentDto(i, { siteName: place }),
        defaultPublicMessage: defaultPublicMessage({ place, startedAt: i.startedAt, eta: i.eta }),
        routers: routers.map((r) => ({ ...r, lastHeartbeatAt: r.lastHeartbeatAt?.toISOString() ?? null })),
        linkedTickets: linked,
        events: events.map((r) => ({
          id: r.e.id,
          type: r.e.type,
          actorType: r.e.actorType,
          actorName: r.actorName ?? (r.e.actorType === 'system' ? 'NetPort' : null),
          body: r.e.body,
          data: r.e.data,
          createdAt: r.e.createdAt.toISOString(),
        })),
      };
    });
  }

  affected(id: string, q: PageQuery) {
    return this.db.tx(async (tx) => {
      await this.load(tx, id);
      const [{ total }] = await tx.select({ total: count() }).from(incidentAffected).where(eq(incidentAffected.incidentId, id));
      const rows = await tx
        .select({ id: customers.id, fullName: customers.fullName, accountNumber: customers.accountNumber, phone: customers.phone, status: customers.status, addedAt: incidentAffected.addedAt })
        .from(incidentAffected)
        .innerJoin(customers, eq(customers.id, incidentAffected.customerId))
        .where(eq(incidentAffected.incidentId, id))
        .orderBy(customers.fullName)
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => ({ ...r, addedAt: r.addedAt.toISOString() })),
        total,
        q,
      );
    });
  }

  /** Staff declare an outage the detectors can't see (fibre cut upstream, planned work). Starts confirmed. */
  async declare(s: StaffPrincipal, input: DeclareInput) {
    const created = await this.db.tx(async (tx) => {
      let nasIds = [...new Set(input.nasIds ?? [])];
      if (input.siteId) {
        const [site] = await tx.select({ id: sites.id }).from(sites).where(eq(sites.id, input.siteId));
        if (!site) throw notFound('Site', 'SITE_NOT_FOUND');
        const atSite = await tx.select({ id: nasDevices.id }).from(nasDevices).where(eq(nasDevices.siteId, input.siteId));
        nasIds = [...new Set([...nasIds, ...atSite.map((n) => n.id)])];
      }
      if (nasIds.length) {
        const found = await tx.select({ id: nasDevices.id }).from(nasDevices).where(inArray(nasDevices.id, nasIds));
        if (found.length !== nasIds.length) throw notFound('Router', 'NAS_NOT_FOUND');
      }
      const customerImpact = input.customerImpact ?? true;
      const prefs = await this.prefs(tx, s.tenantId);
      const number = await this.nextNumber(tx, s.tenantId);
      const now = new Date();
      const [i] = await tx
        .insert(incidents)
        .values({
          tenantId: s.tenantId,
          number,
          scope: input.siteId ? 'site' : nasIds.length ? 'nas' : 'manual',
          signal: 'manual',
          siteId: input.siteId ?? null,
          nasIds,
          title: input.title,
          status: 'suspected',
          customerImpact,
          pauseSuspensions: prefs.pauseSuspensions && customerImpact,
          publicMessage: input.publicMessage ?? null,
          eta: input.eta ? new Date(input.eta) : null,
          startedAt: now,
          createdById: s.id,
        })
        .returning();
      await this.event(tx, i, 'detected', { type: 'staff', id: s.id }, `Declared by ${s.name}`);
      if (customerImpact) await this.addAffected(tx, i, { nasIds });
      await this.attachOpenTickets(tx, i, prefs);
      return i;
    });
    await this.confirm(s.tenantId, created.id, { type: 'staff', id: s.id });
    return this.detail(created.id);
  }

  async update(s: StaffPrincipal, id: string, patch: IncidentPatch) {
    const actor: Actor = { type: 'staff', id: s.id };
    const { before, after } = await this.db.tx(async (tx) => {
      const before = await this.load(tx, id);
      if (before.status === 'resolved' && Object.keys(patch).some((k) => k !== 'rootCause' && k !== 'forceMajeure')) {
        throw badRequest('INCIDENT_RESOLVED', 'A resolved incident can only get a root cause or force-majeure mark');
      }
      if (patch.status && !canMoveTo(before.status, patch.status)) throw badRequest('INVALID_TRANSITION', `Can't move from ${before.status} to ${patch.status}`);
      if (patch.eta && new Date(patch.eta).getTime() < Date.now() - 60_000) throw badRequest('ETA_IN_PAST', 'The ETA is in the past');
      const set: Partial<typeof incidents.$inferInsert> = {};
      if (patch.title !== undefined) set.title = patch.title;
      if (patch.publicMessage !== undefined) set.publicMessage = patch.publicMessage;
      if (patch.eta !== undefined) set.eta = patch.eta ? new Date(patch.eta) : null;
      if (patch.rootCause !== undefined) set.rootCause = patch.rootCause;
      if (patch.forceMajeure !== undefined) set.forceMajeure = patch.forceMajeure;
      // Confirm and resolve run through their own paths (with their side effects).
      if (patch.status === 'mitigating' || (patch.status === 'confirmed' && before.status === 'mitigating')) set.status = patch.status;
      const [after] = Object.keys(set).length ? await tx.update(incidents).set(set).where(eq(incidents.id, id)).returning() : [before];
      if (set.status && set.status !== before.status) await this.event(tx, after, 'status_changed', actor, null, { from: before.status, to: set.status });
      if (patch.publicMessage !== undefined && patch.publicMessage !== before.publicMessage) await this.event(tx, after, 'update', actor, patch.publicMessage ?? 'Back to the standard message');
      if (patch.eta !== undefined && after.eta?.getTime() !== before.eta?.getTime()) await this.event(tx, after, 'eta_set', actor, after.eta ? after.eta.toISOString() : 'ETA cleared');
      return { before, after };
    });
    if (patch.status === 'confirmed' && before.status === 'suspected') await this.confirm(s.tenantId, id, actor);
    if (patch.status === 'resolved') await this.resolve(s.tenantId, id, actor, `Resolved by ${s.name}`);
    void after;
    return this.detail(id);
  }

  // ---------------------------------------------------------------- public

  /** Active outages covering a subscriber (banner in the app). Only confirmed ones: honest states. */
  forCustomer(tenantId: string, customerId: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx
        .select({ i: incidents, siteName: sites.name })
        .from(incidentAffected)
        .innerJoin(incidents, eq(incidents.id, incidentAffected.incidentId))
        .leftJoin(sites, eq(sites.id, incidents.siteId))
        .where(and(eq(incidentAffected.customerId, customerId), eq(incidents.customerImpact, true), inArray(incidents.status, ['confirmed', 'mitigating'])))
        .orderBy(desc(incidents.startedAt))
        .limit(3);
      return rows.map((r) => publicNotice(r.i, r.siteName));
    });
  }

  /** Active outage on a router (captive portal banner). */
  async noticeForNas(tx: Tx, nasId: string) {
    const [row] = await tx
      .select({ i: incidents, siteName: sites.name })
      .from(incidents)
      .leftJoin(sites, eq(sites.id, incidents.siteId))
      .where(and(arrayOverlaps(incidents.nasIds, [nasId]), eq(incidents.customerImpact, true), inArray(incidents.status, ['confirmed', 'mitigating'])))
      .orderBy(desc(incidents.startedAt))
      .limit(1);
    return row ? publicNotice(row.i, row.siteName) : null;
  }

  async setPrefs(tenantId: string, patch: Partial<IncidentPrefs>) {
    return this.db.withTenant(tenantId, async (tx) => {
      if (patch.defaultOnCallStaffId) {
        const [st] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(and(eq(staffUsers.id, patch.defaultOnCallStaffId), eq(staffUsers.status, 'active')));
        if (!st) throw notFound('Staff member', 'STAFF_NOT_FOUND');
      }
      const merged = { ...(await this.prefs(tx, tenantId)), ...patch };
      await tx.update(tenantSettings).set({ incidentPrefs: merged }).where(eq(tenantSettings.tenantId, tenantId));
      return merged;
    });
  }

  async setOnCall(siteId: string, staffId: string | null) {
    return this.db.tx(async (tx) => {
      if (staffId) {
        const [st] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(and(eq(staffUsers.id, staffId), eq(staffUsers.status, 'active')));
        if (!st) throw notFound('Staff member', 'STAFF_NOT_FOUND');
      }
      const [s] = await tx.update(sites).set({ onCallStaffId: staffId }).where(eq(sites.id, siteId)).returning({ id: sites.id, onCallStaffId: sites.onCallStaffId });
      if (!s) throw notFound('Site', 'SITE_NOT_FOUND');
      return s;
    });
  }

  /** Sites with their on-call technician (for the on-call screen). */
  onCallList() {
    return this.db.tx(async (tx) =>
      tx
        .select({ siteId: sites.id, siteName: sites.name, staffId: staffUsers.id, staffName: staffUsers.fullName, staffPhone: staffUsers.phone })
        .from(sites)
        .leftJoin(staffUsers, eq(staffUsers.id, sites.onCallStaffId))
        .orderBy(sites.name),
    );
  }
}

export type { IncidentSeverity };
