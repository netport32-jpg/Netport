import { sql } from 'drizzle-orm';
import { check, doublePrecision, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers } from './billing';
import { sites } from './network';
import { jobs } from './operations';
import { staffUsers } from './tenancy';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

// ---------------------------------------------------------------- network & fibre map

export type MapNodeKind = 'olt' | 'cabinet' | 'splitter' | 'closure' | 'pole' | 'tower' | 'ap' | 'other';
export const MAP_NODE_KINDS: readonly MapNodeKind[] = ['olt', 'cabinet', 'splitter', 'closure', 'pole', 'tower', 'ap', 'other'];

/** A point on the ISP's network map: OLT, splitter, joint closure, mast, access point… */
export const mapNodes = pgTable(
  'map_nodes',
  {
    id: pk(),
    tenantId: tenantRef(),
    kind: text('kind').$type<MapNodeKind>().notNull(),
    name: text('name').notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }),
    /** Splitters and OLT cards: how many ports, and how many are used. */
    ports: integer('ports'),
    portsUsed: integer('ports_used'),
    notes: text('notes').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('map_nodes_tenant_idx').on(t.tenantId),
    check('map_nodes_lat', sql`${t.latitude} between -90 and 90`),
    check('map_nodes_lng', sql`${t.longitude} between -180 and 180`),
    check('map_nodes_ports', sql`${t.portsUsed} is null or ${t.ports} is null or ${t.portsUsed} <= ${t.ports}`),
  ],
);

export type MapRouteKind = 'backbone' | 'distribution' | 'drop' | 'wireless';
export const MAP_ROUTE_KINDS: readonly MapRouteKind[] = ['backbone', 'distribution', 'drop', 'wireless'];
export type MapRouteStatus = 'planned' | 'live' | 'damaged';
export const MAP_ROUTE_STATUSES: readonly MapRouteStatus[] = ['planned', 'live', 'damaged'];

/** A fibre run or wireless link, drawn as a line of points. Length is worked out on save. */
export const mapRoutes = pgTable(
  'map_routes',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    kind: text('kind').$type<MapRouteKind>().notNull(),
    status: text('status').$type<MapRouteStatus>().notNull().default('live'),
    /** [[lat, lng], …], at least two points. */
    path: jsonb('path').$type<[number, number][]>().notNull(),
    lengthM: integer('length_m').notNull().default(0),
    cores: integer('cores'),
    fromNodeId: uuid('from_node_id').references(() => mapNodes.id, { onDelete: 'set null' }),
    toNodeId: uuid('to_node_id').references(() => mapNodes.id, { onDelete: 'set null' }),
    notes: text('notes').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('map_routes_tenant_idx').on(t.tenantId)],
);

// ---------------------------------------------------------------- equipment

export type EquipmentKind = 'router' | 'onu' | 'cpe' | 'switch' | 'radio' | 'olt' | 'cable' | 'other';
export const EQUIPMENT_KINDS: readonly EquipmentKind[] = ['router', 'onu', 'cpe', 'switch', 'radio', 'olt', 'cable', 'other'];
export type EquipmentStatus = 'in_stock' | 'with_technician' | 'installed' | 'faulty' | 'retired';
export const EQUIPMENT_STATUSES: readonly EquipmentStatus[] = ['in_stock', 'with_technician', 'installed', 'faulty', 'retired'];

/** Stock the ISP owns: in the store, with a technician, at a customer's home or at a site. */
export const equipmentItems = pgTable(
  'equipment_items',
  {
    id: pk(),
    tenantId: tenantRef(),
    kind: text('kind').$type<EquipmentKind>().notNull(),
    model: text('model').notNull(),
    serial: text('serial'),
    mac: text('mac'),
    status: text('status').$type<EquipmentStatus>().notNull().default('in_stock'),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }),
    staffId: uuid('staff_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    /** What it cost, whole KES. */
    costKes: integer('cost_kes'),
    notes: text('notes').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('equipment_items_customer_id_fk_idx').on(t.customerId),
    uniqueIndex('equipment_serial_uq').on(t.tenantId, t.serial).where(sql`${t.serial} is not null`),
    index('equipment_status_idx').on(t.tenantId, t.status),
    index('equipment_customer_idx').on(t.customerId).where(sql`${t.customerId} is not null`),
  ],
);

/** waiting = still with the customer; the rest say how the line ended. */
export type CollectionStatus = 'waiting' | 'collected' | 'lost' | 'written_off' | 'came_back' | 'moved';
export type LeftReason = 'deleted' | 'cancelled' | 'lapsed';

/** The ISP's equipment still at the home of a customer who left. What the item was is copied, so the line stays true later. */
export const equipmentCollections = pgTable(
  'equipment_collections',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    equipmentId: uuid('equipment_id').references(() => equipmentItems.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    status: text('status').$type<CollectionStatus>().notNull().default('waiting'),
    leftReason: text('left_reason').$type<LeftReason>().notNull(),
    leftAt: ts('left_at').notNull(),
    kind: text('kind').$type<EquipmentKind>().notNull(),
    model: text('model').notNull(),
    serial: text('serial'),
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    resolvedAt: ts('resolved_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('equipment_collections_open_uq').on(t.equipmentId).where(sql`status = 'waiting'`),
    index('equipment_collections_equipment_id_fk_idx').on(t.equipmentId),
    index('equipment_collections_customer_id_fk_idx').on(t.customerId),
    index('equipment_collections_job_id_fk_idx').on(t.jobId),
    index('equipment_collections_tenant_idx').on(t.tenantId, t.status, t.leftAt),
    check('equipment_collections_status_ck', sql`status in ('waiting','collected','lost','written_off','came_back','moved')`),
    check('equipment_collections_reason_ck', sql`left_reason in ('deleted','cancelled','lapsed')`),
  ],
);

export type CollectionEventType = 'listed' | 'job_booked' | 'collected' | 'lost' | 'written_off' | 'came_back' | 'moved';

/** Who did what to a line, and when. Never changed afterwards (the database refuses). */
export const equipmentCollectionEvents = pgTable(
  'equipment_collection_events',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    collectionId: uuid('collection_id')
      .notNull()
      .references(() => equipmentCollections.id, { onDelete: 'cascade' }),
    type: text('type').$type<CollectionEventType>().notNull(),
    actorId: uuid('actor_id'),
    note: text('note'),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('equipment_collection_events_line_idx').on(t.collectionId, t.createdAt), index('equipment_collection_events_tenant_idx').on(t.tenantId)],
);
