import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import { notFound, unprocessable } from '../common/errors';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  equipmentItems,
  mapNodes,
  mapRoutes,
  sites,
  staffUsers,
  type EquipmentKind,
  type EquipmentStatus,
  type MapNodeKind,
  type MapRouteKind,
  type MapRouteStatus,
} from '../database/schema';

type NodeRow = typeof mapNodes.$inferSelect;
type RouteRow = typeof mapRoutes.$inferSelect;
type ItemRow = typeof equipmentItems.$inferSelect;

export interface NodeInput {
  kind: MapNodeKind;
  name: string;
  latitude: number;
  longitude: number;
  siteId?: string | null;
  ports?: number | null;
  portsUsed?: number | null;
  notes?: string;
}

export interface RouteInput {
  name: string;
  kind: MapRouteKind;
  status?: MapRouteStatus;
  path: [number, number][];
  cores?: number | null;
  fromNodeId?: string | null;
  toNodeId?: string | null;
  notes?: string;
}

export interface ItemInput {
  kind: EquipmentKind;
  model: string;
  serial?: string | null;
  mac?: string | null;
  status?: EquipmentStatus;
  customerId?: string | null;
  siteId?: string | null;
  staffId?: string | null;
  costKes?: number | null;
  notes?: string;
}

/** Great-circle length of a drawn line, in whole metres. */
export function pathLengthM(path: [number, number][]): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  let m = 0;
  for (let i = 1; i < path.length; i++) {
    const [la1, lo1] = path[i - 1];
    const [la2, lo2] = path[i];
    const a = Math.sin(rad(la2 - la1) / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(rad(lo2 - lo1) / 2) ** 2;
    m += 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  return Math.round(m);
}

const nodeDto = (n: NodeRow) => ({
  id: n.id,
  kind: n.kind,
  name: n.name,
  latitude: n.latitude,
  longitude: n.longitude,
  siteId: n.siteId,
  ports: n.ports,
  portsUsed: n.portsUsed,
  notes: n.notes,
  updatedAt: n.updatedAt.toISOString(),
});
const routeDto = (r: RouteRow) => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  status: r.status,
  path: r.path,
  lengthM: r.lengthM,
  cores: r.cores,
  fromNodeId: r.fromNodeId,
  toNodeId: r.toNodeId,
  notes: r.notes,
  updatedAt: r.updatedAt.toISOString(),
});

/** Network → Network & fibre map, and Network → Equipment. RLS keeps each ISP to its own rows. */
@Injectable()
export class InfrastructureService {
  constructor(private readonly db: DatabaseService) {}

  // ---------------------------------------------------------------- map

  /** Everything the map draws in one call: sites with routers, nodes, routes, customer pins. */
  map(o: { withNames: boolean; exact?: boolean } = { withNames: false }) {
    return this.db.tx(async (tx) => {
      const siteRows = await tx
        .select({
          id: sites.id,
          name: sites.name,
          latitude: sites.latitude,
          longitude: sites.longitude,
          routers: sql<number>`(select count(*) from nas_devices n where n.site_id = ${sites.id})::int`,
          down: sql<number>`(select count(*) from nas_devices n where n.site_id = ${sites.id} and n.status = 'offline')::int`,
        })
        .from(sites)
        .orderBy(asc(sites.name));
      const nodes = await tx.select().from(mapNodes).orderBy(asc(mapNodes.name));
      const routes = await tx.select().from(mapRoutes).orderBy(asc(mapRoutes.name));
      // Located customers (install check-in, their own phone, or a staff pin), with live status, capped for the browser.
      const pins = (
        await tx.execute(sql`
          select c.id, c.full_name as name, c.account_number, c.latitude, c.longitude, c.status, c.map_node_id, c.location_source,
            exists(select 1 from radius_sessions s where s.customer_id = c.id and s.stopped_at is null
              and s.updated_at > now() - interval '15 minutes') as online
          from customers c
          where c.latitude is not null and c.deleted_at is null
          order by c.located_at desc nulls last
          limit 5000
        `)
      ).rows as {
        id: string;
        name: string;
        account_number: string;
        latitude: number;
        longitude: number;
        status: string;
        map_node_id: string | null;
        location_source: string | null;
        online: boolean;
      }[];
      return {
        sites: siteRows,
        nodes: nodes.map(nodeDto),
        routes: routes.map(routeDto),
        // Names only for staff who may find customers; network-only staff see anonymous dots.
        // Without "See home locations" the dot is rounded to ~100 m: enough to see where outages are, not which house.
        customers: pins.map((p) => ({
          id: o.exact ? p.id : null,
          name: o.withNames ? p.name : null,
          accountNumber: o.withNames ? p.account_number : null,
          latitude: o.exact ? Number(p.latitude) : Math.round(Number(p.latitude) * 1000) / 1000,
          longitude: o.exact ? Number(p.longitude) : Math.round(Number(p.longitude) * 1000) / 1000,
          status: p.status,
          online: !!p.online,
          mapNodeId: p.map_node_id,
          source: p.location_source,
        })),
        totals: {
          fibreM: routes.filter((r) => r.kind !== 'wireless').reduce((n, r) => n + r.lengthM, 0),
          splitterPortsFree: nodes.filter((n) => n.kind === 'splitter' && n.ports !== null).reduce((n, x) => n + (x.ports! - (x.portsUsed ?? 0)), 0),
          damaged: routes.filter((r) => r.status === 'damaged').length,
        },
      };
    });
  }

  async createNode(tenantId: string, b: NodeInput) {
    return this.db.tx(async (tx) => {
      await this.assertSite(tx, b.siteId);
      const [row] = await tx.insert(mapNodes).values({ tenantId, ...b, notes: b.notes ?? '' }).returning();
      return nodeDto(row);
    });
  }

  async updateNode(id: string, b: Partial<NodeInput>) {
    return this.db.tx(async (tx) => {
      await this.assertSite(tx, b.siteId);
      const [row] = await tx.update(mapNodes).set(b).where(eq(mapNodes.id, id)).returning();
      if (!row) throw notFound('Map point', 'MAP_NODE_NOT_FOUND');
      return nodeDto(row);
    });
  }

  deleteNode(id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx.delete(mapNodes).where(eq(mapNodes.id, id)).returning({ id: mapNodes.id });
      if (!row) throw notFound('Map point', 'MAP_NODE_NOT_FOUND');
      return { ok: true };
    });
  }

  async createRoute(tenantId: string, b: RouteInput) {
    return this.db.tx(async (tx) => {
      await this.assertNodes(tx, b.fromNodeId, b.toNodeId);
      const [row] = await tx
        .insert(mapRoutes)
        .values({ tenantId, ...b, notes: b.notes ?? '', lengthM: pathLengthM(b.path) })
        .returning();
      return routeDto(row);
    });
  }

  async updateRoute(id: string, b: Partial<RouteInput>) {
    return this.db.tx(async (tx) => {
      await this.assertNodes(tx, b.fromNodeId, b.toNodeId);
      const [row] = await tx
        .update(mapRoutes)
        .set({ ...b, ...(b.path ? { lengthM: pathLengthM(b.path) } : {}) })
        .where(eq(mapRoutes.id, id))
        .returning();
      if (!row) throw notFound('Route', 'MAP_ROUTE_NOT_FOUND');
      return routeDto(row);
    });
  }

  deleteRoute(id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx.delete(mapRoutes).where(eq(mapRoutes.id, id)).returning({ id: mapRoutes.id });
      if (!row) throw notFound('Route', 'MAP_ROUTE_NOT_FOUND');
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- equipment

  listEquipment(q: PageQuery & { status?: EquipmentStatus; kind?: EquipmentKind; search?: string }) {
    return this.db.tx(async (tx) => {
      const term = q.search?.trim() ? `%${q.search.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
      const where: SQL | undefined = and(
        q.status ? eq(equipmentItems.status, q.status) : undefined,
        q.kind ? eq(equipmentItems.kind, q.kind) : undefined,
        term ? sql`(${equipmentItems.model} ilike ${term} or ${equipmentItems.serial} ilike ${term} or ${equipmentItems.mac} ilike ${term} or ${customers.fullName} ilike ${term})` : undefined,
      );
      const base = tx
        .select({ total: sql<number>`count(*)::int` })
        .from(equipmentItems)
        .leftJoin(customers, eq(customers.id, equipmentItems.customerId));
      const [{ total }] = await base.where(where);
      const rows = await tx
        .select({ e: equipmentItems, customerName: customers.fullName, siteName: sites.name, staffName: staffUsers.fullName })
        .from(equipmentItems)
        .leftJoin(customers, eq(customers.id, equipmentItems.customerId))
        .leftJoin(sites, eq(sites.id, equipmentItems.siteId))
        .leftJoin(staffUsers, eq(staffUsers.id, equipmentItems.staffId))
        .where(where)
        .orderBy(desc(equipmentItems.updatedAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      const summary = await tx
        .select({ status: equipmentItems.status, n: sql<number>`count(*)::int`, value: sql<number>`coalesce(sum(${equipmentItems.costKes}), 0)::int` })
        .from(equipmentItems)
        .groupBy(equipmentItems.status);
      return {
        ...paged(
          rows.map((r) => ({ ...this.itemDto(r.e), customerName: r.customerName, siteName: r.siteName, staffName: r.staffName })),
          total,
          q,
        ),
        summary: Object.fromEntries(summary.map((s) => [s.status, { count: s.n, valueKes: s.value }])),
      };
    });
  }

  async createItem(tenantId: string, b: ItemInput) {
    return this.db.tx(async (tx) => {
      const values = await this.checkItem(tx, b);
      try {
        const [row] = await tx.insert(equipmentItems).values({ tenantId, ...values, notes: b.notes ?? '' }).returning();
        return this.itemDto(row);
      } catch (err) {
        throw this.duplicate(err);
      }
    });
  }

  async updateItem(id: string, b: Partial<ItemInput>) {
    return this.db.tx(async (tx) => {
      const values = await this.checkItem(tx, b);
      try {
        const [row] = await tx.update(equipmentItems).set(values).where(eq(equipmentItems.id, id)).returning();
        if (!row) throw notFound('Equipment', 'EQUIPMENT_NOT_FOUND');
        return this.itemDto(row);
      } catch (err) {
        throw this.duplicate(err);
      }
    });
  }

  deleteItem(id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx.delete(equipmentItems).where(eq(equipmentItems.id, id)).returning({ id: equipmentItems.id });
      if (!row) throw notFound('Equipment', 'EQUIPMENT_NOT_FOUND');
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- internals

  private itemDto(e: ItemRow) {
    return {
      id: e.id,
      kind: e.kind,
      model: e.model,
      serial: e.serial,
      mac: e.mac,
      status: e.status,
      customerId: e.customerId,
      siteId: e.siteId,
      staffId: e.staffId,
      costKes: e.costKes,
      notes: e.notes,
      updatedAt: e.updatedAt.toISOString(),
    };
  }

  /** Where an item is must match its status, and every reference must be this ISP's own. */
  private async checkItem<T extends Partial<ItemInput>>(tx: Tx, b: T): Promise<T> {
    const out = { ...b };
    if (out.serial !== undefined) out.serial = out.serial?.trim() ? out.serial.trim().toUpperCase() : null;
    if (out.mac !== undefined) out.mac = out.mac?.trim() ? out.mac.trim().toUpperCase().replace(/-/g, ':') : null;
    if (out.status === 'installed' && out.customerId === undefined && out.siteId === undefined) {
      // Partial update: the caller keeps the current placement.
    } else if (out.status === 'installed' && !out.customerId && !out.siteId) {
      throw unprocessable('EQUIPMENT_PLACE_REQUIRED', 'Say which customer or site it is installed at');
    }
    if (out.status === 'with_technician' && out.staffId === null) throw unprocessable('EQUIPMENT_STAFF_REQUIRED', 'Say which technician has it');
    if (out.status === 'in_stock' || out.status === 'retired') Object.assign(out, { customerId: null, staffId: null });
    if (out.customerId) {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, out.customerId));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    }
    if (out.staffId) {
      const [st] = await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.id, out.staffId));
      if (!st) throw notFound('Staff member', 'STAFF_NOT_FOUND');
    }
    await this.assertSite(tx, out.siteId);
    return out;
  }

  private duplicate(err: unknown): unknown {
    const e = err as { code?: string; cause?: { code?: string } };
    if (e.code === '23505' || e.cause?.code === '23505') return unprocessable('EQUIPMENT_SERIAL_TAKEN', 'Another item already has that serial number');
    return err;
  }

  private async assertSite(tx: Tx, siteId: string | null | undefined) {
    if (!siteId) return;
    const [s] = await tx.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId));
    if (!s) throw notFound('Site', 'SITE_NOT_FOUND');
  }

  private async assertNodes(tx: Tx, ...ids: (string | null | undefined)[]) {
    for (const id of ids) {
      if (!id) continue;
      const [n] = await tx.select({ id: mapNodes.id }).from(mapNodes).where(eq(mapNodes.id, id));
      if (!n) throw notFound('Map point', 'MAP_NODE_NOT_FOUND');
    }
  }
}
