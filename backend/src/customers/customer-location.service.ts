import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { conflict, notFound, unprocessable } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { MessagingService } from '../messaging/messaging.service';
import { tenantUrl } from '../tenancy/portal-url';
import { GEOHASH_AREA_PRECISION, geohashCentre, plausiblePoint } from '../common/geo';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, jobs, mapNodes, OPEN_JOB_STATUSES, tenants, ticketEvents, tickets, type CustomerLocationSource } from '../database/schema';

export interface PointInput {
  latitude: number;
  longitude: number;
  accuracyM?: number | null;
}

/** A phone fix worse than this is a guess (indoors, no GPS): we ask them to try again outside. */
export const MAX_ACCURACY_M = 300;

/**
 * Which sources may replace which. A technician standing in the house (install) and a staff pin
 * outrank the subscriber's own phone; the subscriber can refine only their own earlier share.
 */
export function mayOverwrite(current: CustomerLocationSource | null, next: CustomerLocationSource): boolean {
  if (!current) return true;
  if (next === 'staff') return true;
  if (next === 'install') return current !== 'staff';
  if (next === 'customer') return current === 'customer' || current === 'import';
  return false;
}

/** How likely a group is a real outage rather than people switching routers off. */
export function outageLikelihood(g: { total: number; offline: number; tickets24h: number }): 'likely' | 'possible' | 'normal' {
  const share = g.total ? g.offline / g.total : 0;
  if ((g.offline >= 3 && share >= 0.6) || g.tickets24h >= 3 || (g.tickets24h >= 2 && share >= 0.4)) return 'likely';
  if ((g.offline >= 2 && share >= 0.4) || g.tickets24h >= 1) return 'possible';
  return 'normal';
}

export interface OutageArea {
  key: string;
  kind: 'node' | 'area';
  label: string;
  mapNodeId: string | null;
  latitude: number;
  longitude: number;
  total: number;
  online: number;
  offline: number;
  tickets24h: number;
  likelihood: 'likely' | 'possible' | 'normal';
  /** First few offline customers (names only for staff who may find customers). */
  offlineCustomers: { id: string; name: string | null; accountNumber: string | null }[];
}

/** Role-level "See home locations" (owners always). */
export const seesHomes = (s: Pick<StaffPrincipal, 'isOwner' | 'permissions'>) => s.isOwner || s.permissions.has('customers.location');

/** How soon the same customer may be asked again to share their location. */
export const LOCATION_REQUEST_COOLDOWN_MS = 10 * 60_000;

@Injectable()
export class CustomerLocationService {
  private readonly logger = new Logger(CustomerLocationService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
  ) {}

  /**
   * Who may see a home's exact spot: staff whose role has "See home locations", or anyone while
   * they're assigned an open job or ticket for that customer (the technician going there).
   */
  async canSeeHome(tx: Tx, staff: StaffPrincipal, customerId: string): Promise<boolean> {
    if (seesHomes(staff)) return true;
    const [job] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.customerId, customerId), eq(jobs.assigneeId, staff.id), inArray(jobs.status, [...OPEN_JOB_STATUSES])))
      .limit(1);
    if (job) return true;
    const [t] = await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(and(eq(tickets.customerId, customerId), eq(tickets.assignedToId, staff.id), inArray(tickets.status, ['open', 'in_progress'])))
      .limit(1);
    return !!t;
  }

  /**
   * Ask the customer to share their home location from the app (in-app notice and SMS with a
   * link). Their share clears the request and flags their open tickets for the team.
   */
  async requestFromCustomer(staff: StaffPrincipal, customerId: string, ticketId?: string | null) {
    const out = await this.db.tx(async (tx) => {
      const [c] = await tx
        .select({ id: customers.id, phone: customers.phone, name: customers.fullName, requestedAt: customers.locationRequestedAt, latitude: customers.latitude, source: customers.locationSource })
        .from(customers)
        .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)))
        .for('update');
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      if (c.requestedAt && Date.now() - c.requestedAt.getTime() < LOCATION_REQUEST_COOLDOWN_MS) {
        throw conflict('LOCATION_ALREADY_REQUESTED', 'We asked this customer a few minutes ago. Give them a little time to share it.');
      }
      if (c.latitude != null && c.source && c.source !== 'customer' && c.source !== 'import') {
        throw conflict('LOCATION_ALREADY_PLACED', 'This home was already placed by a technician or staff. Move the pin yourself if it is wrong.');
      }
      if (ticketId) {
        const [t] = await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.id, ticketId), eq(tickets.customerId, customerId)));
        if (!t) throw notFound('Ticket', 'TICKET_NOT_FOUND');
      }
      const now = new Date();
      await tx.update(customers).set({ locationRequestedAt: now, locationRequestedById: staff.id }).where(eq(customers.id, customerId));
      if (ticketId) {
        await tx.insert(ticketEvents).values({
          tenantId: staff.tenantId,
          ticketId,
          actorType: 'staff',
          actorId: staff.id,
          type: 'comment',
          body: 'We have asked you to share your home location in the app, so our technician can find you.',
        });
      }
      const [t] = await tx.select({ name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, staff.tenantId));
      return { c, isp: t?.name ?? 'Your internet provider', slug: t?.slug ?? '', at: now };
    });
    const link = out.slug ? tenantUrl(out.slug, '/app?share=location') : '';
    await this.messaging
      .notifyCustomer({
        tenantId: staff.tenantId,
        customerId,
        type: 'system',
        title: 'Please share your home location',
        body: `${out.isp} needs your home location so a technician can find you. Open the app at home and tap "Share my location".`,
        href: '/app?share=location',
        dedupeKey: `location_request:${customerId}:${out.at.getTime()}`,
        smsTo: out.c.phone,
        smsBody: `${out.isp}: please share your home location so our technician can find you. At home, open ${link || 'the app'} and tap Share my location.`,
        respectPrefs: false,
      })
      .catch((err: Error) => this.logger.warn({ customerId, err: err.message }, 'Location request notice failed'));
    return { requestedAt: out.at.toISOString() };
  }

  /** Writes the point if `source` may replace what is there; returns whether it did. */
  async setPoint(tx: Tx, customerId: string, p: PointInput, source: CustomerLocationSource): Promise<boolean> {
    if (!plausiblePoint(p.latitude, p.longitude)) throw unprocessable('LOCATION_IMPLAUSIBLE', 'That location looks wrong. Try again with GPS on.');
    const allowed: CustomerLocationSource[] = (['install', 'customer', 'staff', 'import'] as const).filter((s) => mayOverwrite(s, source));
    const rows = await tx
      .update(customers)
      .set({
        latitude: p.latitude,
        longitude: p.longitude,
        locationAccuracyM: p.accuracyM == null ? null : Math.round(p.accuracyM),
        locationSource: source,
        locatedAt: new Date(),
      })
      .where(
        and(
          eq(customers.id, customerId),
          allowed.length ? or(isNull(customers.locationSource), inArray(customers.locationSource, allowed)) : isNull(customers.locationSource),
        ),
      )
      .returning({ id: customers.id });
    return rows.length > 0;
  }

  /** Staff pin (Customers → customer → Location). */
  setByStaff(customerId: string, p: PointInput) {
    return this.db.tx(async (tx) => {
      await this.assertCustomer(tx, customerId);
      await this.setPoint(tx, customerId, p, 'staff');
      return this.locationOf(tx, customerId);
    });
  }

  clear(customerId: string) {
    return this.db.tx(async (tx) => {
      await this.assertCustomer(tx, customerId);
      await tx
        .update(customers)
        .set({ latitude: null, longitude: null, locationAccuracyM: null, locationSource: null, locatedAt: null })
        .where(eq(customers.id, customerId));
      return this.locationOf(tx, customerId);
    });
  }

  /** The splitter / closure / AP that serves the home (null to unlink). */
  setMapNode(customerId: string, mapNodeId: string | null) {
    return this.db.tx(async (tx) => {
      await this.assertCustomer(tx, customerId);
      if (mapNodeId) {
        const [n] = await tx.select({ id: mapNodes.id }).from(mapNodes).where(eq(mapNodes.id, mapNodeId));
        if (!n) throw notFound('Map point', 'MAP_NODE_NOT_FOUND');
      }
      await tx.update(customers).set({ mapNodeId }).where(eq(customers.id, customerId));
      return this.locationOf(tx, customerId);
    });
  }

  /** The subscriber shares their phone's location from the app (once, or to refine their own share). */
  setBySubscriber(customerId: string, p: PointInput) {
    if (p.accuracyM != null && p.accuracyM > MAX_ACCURACY_M) {
      throw unprocessable('LOCATION_TOO_ROUGH', `Your phone could only place you within ${Math.round(p.accuracyM)} m. Step outside or turn on GPS and try again.`);
    }
    return this.db.tx(async (tx) => {
      const saved = await this.setPoint(tx, customerId, p, 'customer');
      if (saved) await this.answerRequest(tx, customerId);
      return { saved, ...(await this.locationOf(tx, customerId)) };
    });
  }

  /** The customer shared: close a pending request and put their open tickets in front of the team. */
  private async answerRequest(tx: Tx, customerId: string) {
    const [c] = await tx
      .update(customers)
      .set({ locationRequestedAt: null, locationRequestedById: null })
      .where(and(eq(customers.id, customerId), sql`${customers.locationRequestedAt} is not null`))
      .returning({ tenantId: customers.tenantId, requestedById: customers.locationRequestedById });
    if (!c) return;
    const open = await tx
      .update(tickets)
      .set({ needsStaffAt: new Date() })
      .where(and(eq(tickets.customerId, customerId), inArray(tickets.status, ['open', 'in_progress'])))
      .returning({ id: tickets.id });
    if (open.length) {
      await tx.insert(ticketEvents).values(
        open.map((t) => ({ tenantId: c.tenantId, ticketId: t.id, actorType: 'system' as const, type: 'comment' as const, body: 'The customer shared their home location. It is on their page and on the map.' })),
      );
    }
  }

  async locationOf(tx: Tx, customerId: string) {
    const [c] = await tx
      .select({
        latitude: customers.latitude,
        longitude: customers.longitude,
        accuracyM: customers.locationAccuracyM,
        source: customers.locationSource,
        at: customers.locatedAt,
        geohash: customers.geohash,
        mapNodeId: customers.mapNodeId,
        requestedAt: customers.locationRequestedAt,
      })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    return {
      locationRequestedAt: c.requestedAt?.toISOString() ?? null,
      location:
        c.latitude == null || c.longitude == null
          ? null
          : { latitude: c.latitude, longitude: c.longitude, accuracyM: c.accuracyM, source: c.source, at: c.at?.toISOString() ?? null, area: c.geohash?.slice(0, GEOHASH_AREA_PRECISION) ?? null },
      mapNodeId: c.mapNodeId,
    };
  }

  private async assertCustomer(tx: Tx, id: string) {
    const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.id, id), isNull(customers.deletedAt)));
    if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
  }

  /**
   * Active customers grouped by the map point that serves them, else by neighbourhood (geohash 6,
   * ~1.2 × 0.6 km): how many are online right now, how many are not, and how many reported a
   * problem in the last day. Groups with nobody offline and no tickets are left out.
   */
  outageAreas(o: { withNames: boolean }): Promise<{ areas: OutageArea[]; located: number; unlocated: number }> {
    return this.db.tx(async (tx) => {
      const rows = (
        await tx.execute(sql`
          with live as (
            select distinct s.customer_id from radius_sessions s
            where s.customer_id is not null and s.stopped_at is null and s.updated_at > now() - interval '15 minutes'
          ),
          recent as (
            select t.customer_id, count(*)::int as n from tickets t
            where t.customer_id is not null and t.created_at > now() - interval '24 hours'
            group by t.customer_id
          ),
          located as (
            select c.id, c.full_name, c.account_number, c.map_node_id, left(c.geohash, ${GEOHASH_AREA_PRECISION}) as area,
              c.latitude, c.longitude, (l.customer_id is not null) as online, coalesce(r.n, 0) as tickets
            from customers c
            left join live l on l.customer_id = c.id
            left join recent r on r.customer_id = c.id
            where c.deleted_at is null and c.status = 'active' and (c.map_node_id is not null or c.geohash is not null)
          )
          select coalesce('node:' || x.map_node_id::text, 'area:' || x.area) as key,
            x.map_node_id, max(x.area) as area, n.name as node_name, n.kind as node_kind, n.latitude as node_lat, n.longitude as node_lng,
            avg(x.latitude) as lat, avg(x.longitude) as lng,
            count(*)::int as total,
            count(*) filter (where x.online)::int as online,
            sum(x.tickets)::int as tickets,
            (array_agg(json_build_object('id', x.id, 'name', x.full_name, 'account', x.account_number) order by x.full_name)
              filter (where not x.online))[1:8] as offline_list
          from located x left join map_nodes n on n.id = x.map_node_id
          group by 1, x.map_node_id, n.name, n.kind, n.latitude, n.longitude
          having count(*) filter (where not x.online) > 0 or sum(x.tickets) > 0
        `)
      ).rows as {
        key: string;
        map_node_id: string | null;
        area: string | null;
        node_name: string | null;
        node_kind: string | null;
        node_lat: number | null;
        node_lng: number | null;
        lat: number | null;
        lng: number | null;
        total: number;
        online: number;
        tickets: number;
        offline_list: { id: string; name: string; account: string }[] | null;
      }[];
      const [counts] = (
        await tx.execute(sql`
          select count(*) filter (where map_node_id is not null or latitude is not null)::int as located,
            count(*) filter (where map_node_id is null and latitude is null)::int as unlocated
          from customers where deleted_at is null and status = 'active'
        `)
      ).rows as { located: number; unlocated: number }[];

      const areas = rows.map((r): OutageArea => {
        const total = Number(r.total);
        const online = Number(r.online);
        const tickets24h = Number(r.tickets);
        const centre = r.map_node_id
          ? { lat: Number(r.node_lat), lng: Number(r.node_lng) }
          : r.lat != null
            ? { lat: Number(r.lat), lng: Number(r.lng) }
            : geohashCentre(r.area!);
        return {
          key: r.key,
          kind: r.map_node_id ? 'node' : 'area',
          label: r.map_node_id ? `${r.node_name} (${r.node_kind})` : `Area ${r.area}`,
          mapNodeId: r.map_node_id,
          latitude: centre.lat,
          longitude: centre.lng,
          total,
          online,
          offline: total - online,
          tickets24h,
          likelihood: outageLikelihood({ total, offline: total - online, tickets24h }),
          offlineCustomers: (r.offline_list ?? []).map((c) => ({ id: c.id, name: o.withNames ? c.name : null, accountNumber: o.withNames ? c.account : null })),
        };
      });
      const rank = { likely: 0, possible: 1, normal: 2 } as const;
      areas.sort((a, b) => rank[a.likelihood] - rank[b.likelihood] || b.offline - a.offline || b.tickets24h - a.tickets24h);
      return { areas: areas.slice(0, 200), located: Number(counts?.located ?? 0), unlocated: Number(counts?.unlocated ?? 0) };
    });
  }
}
