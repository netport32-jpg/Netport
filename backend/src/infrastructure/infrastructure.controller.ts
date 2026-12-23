import { seesHomes } from '../customers/customer-location.service';
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { EQUIPMENT_KINDS, EQUIPMENT_STATUSES, MAP_NODE_KINDS, MAP_ROUTE_KINDS, MAP_ROUTE_STATUSES } from '../database/schema';
import { InfrastructureService } from './infrastructure.service';

const enumOf = <T extends string>(v: readonly T[]) => z.enum(v as [T, ...T[]]);
const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);
const notes = z.string().trim().max(1000);

const nodeBase = z
  .object({
    kind: enumOf(MAP_NODE_KINDS),
    name: z.string().trim().min(1).max(80),
    latitude: lat,
    longitude: lng,
    siteId: z.uuid().nullable().optional(),
    ports: z.number().int().min(1).max(1024).nullable().optional(),
    portsUsed: z.number().int().min(0).max(1024).nullable().optional(),
    notes: notes.optional(),
  })
  .strict();
const portsOk = (b: { ports?: number | null; portsUsed?: number | null }) => b.ports == null || b.portsUsed == null || b.portsUsed <= b.ports;
const portsMsg = { message: 'Used ports cannot be more than ports', path: ['portsUsed'] };
const nodeSchema = nodeBase.refine(portsOk, portsMsg);
const nodePatch = nodeBase.partial().refine(portsOk, portsMsg);

const routeSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: enumOf(MAP_ROUTE_KINDS),
    status: enumOf(MAP_ROUTE_STATUSES).optional(),
    path: z.array(z.tuple([lat, lng])).min(2).max(2000),
    cores: z.number().int().min(1).max(864).nullable().optional(),
    fromNodeId: z.uuid().nullable().optional(),
    toNodeId: z.uuid().nullable().optional(),
    notes: notes.optional(),
  })
  .strict();

const itemSchema = z
  .object({
    kind: enumOf(EQUIPMENT_KINDS),
    model: z.string().trim().min(1).max(80),
    serial: z.string().trim().max(80).nullable().optional(),
    mac: z
      .string()
      .trim()
      .regex(/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/, 'Use a MAC like AA:BB:CC:DD:EE:FF')
      .nullable()
      .optional()
      .or(z.literal('')),
    status: enumOf(EQUIPMENT_STATUSES).optional(),
    customerId: z.uuid().nullable().optional(),
    siteId: z.uuid().nullable().optional(),
    staffId: z.uuid().nullable().optional(),
    costKes: z.number().int().min(0).max(10_000_000).nullable().optional(),
    notes: notes.optional(),
  })
  .strict();

const itemList = zPageQuery
  .extend({ status: enumOf(EQUIPMENT_STATUSES).optional(), kind: enumOf(EQUIPMENT_KINDS).optional(), search: z.string().trim().max(80).optional() })
  .strict();

/** Network → Network & fibre map, and Network → Equipment. */
@Controller('network')
export class InfrastructureController {
  constructor(private readonly infra: InfrastructureService) {}

  @RequirePermissions('network.view')
  @Get('map')
  map(@CurrentStaff() s: StaffPrincipal) {
    return this.infra.map({ withNames: s.permissions.has('customers.search') && seesHomes(s), exact: seesHomes(s) });
  }

  @RequirePermissions('network.manage')
  @Audit('map.node.create', 'map_node')
  @Post('map/nodes')
  createNode(@CurrentStaff() s: StaffPrincipal, @Body(zBody(nodeSchema)) b: z.infer<typeof nodeSchema>) {
    return this.infra.createNode(s.tenantId, b);
  }

  @RequirePermissions('network.manage')
  @Audit('map.node.update', 'map_node', 'id')
  @Patch('map/nodes/:id')
  updateNode(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(nodePatch)) b: z.infer<typeof nodePatch>) {
    return this.infra.updateNode(id, b);
  }

  @RequirePermissions('network.manage')
  @Audit('map.node.delete', 'map_node', 'id')
  @Delete('map/nodes/:id')
  deleteNode(@Param('id', ParseUUIDPipe) id: string) {
    return this.infra.deleteNode(id);
  }

  @RequirePermissions('network.manage')
  @Audit('map.route.create', 'map_route')
  @Post('map/routes')
  createRoute(@CurrentStaff() s: StaffPrincipal, @Body(zBody(routeSchema)) b: z.infer<typeof routeSchema>) {
    return this.infra.createRoute(s.tenantId, b);
  }

  @RequirePermissions('network.manage')
  @Audit('map.route.update', 'map_route', 'id')
  @Patch('map/routes/:id')
  updateRoute(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(routeSchema.partial())) b: Partial<z.infer<typeof routeSchema>>) {
    return this.infra.updateRoute(id, b);
  }

  @RequirePermissions('network.manage')
  @Audit('map.route.delete', 'map_route', 'id')
  @Delete('map/routes/:id')
  deleteRoute(@Param('id', ParseUUIDPipe) id: string) {
    return this.infra.deleteRoute(id);
  }

  @RequirePermissions('equipment.view')
  @Get('equipment')
  equipment(@Query(zBody(itemList)) q: z.infer<typeof itemList>) {
    return this.infra.listEquipment(q);
  }

  @RequirePermissions('equipment.manage')
  @Audit('equipment.create', 'equipment')
  @Post('equipment')
  createItem(@CurrentStaff() s: StaffPrincipal, @Body(zBody(itemSchema)) b: z.infer<typeof itemSchema>) {
    return this.infra.createItem(s.tenantId, { ...b, mac: b.mac || null });
  }

  @RequirePermissions('equipment.manage')
  @Audit('equipment.update', 'equipment', 'id')
  @Patch('equipment/:id')
  updateItem(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(itemSchema.partial())) b: Partial<z.infer<typeof itemSchema>>) {
    return this.infra.updateItem(id, b.mac === '' ? { ...b, mac: null } : (b));
  }

  @RequirePermissions('equipment.manage')
  @Audit('equipment.delete', 'equipment', 'id')
  @Delete('equipment/:id')
  deleteItem(@Param('id', ParseUUIDPipe) id: string) {
    return this.infra.deleteItem(id);
  }
}
