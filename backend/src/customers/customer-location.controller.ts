import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { CustomerLocationService } from './customer-location.service';

export const pointSchema = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).max(100_000).nullable().optional(),
  })
  .strict();
const nodeSchema = z.object({ mapNodeId: z.uuid().nullable() }).strict();

/** Where a customer's home is, and which map point serves it; outage grouping by area. */
@Controller()
export class CustomerLocationController {
  constructor(private readonly locations: CustomerLocationService) {}

  @RequireAnyPermission('customers.edit', 'network.manage')
  @Audit('customer.location_set', 'customer')
  @Put('customers/:id/location')
  set(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(pointSchema)) b: z.infer<typeof pointSchema>) {
    return this.locations.setByStaff(id, b);
  }

  @RequireAnyPermission('customers.edit', 'network.manage')
  @Audit('customer.location_clear', 'customer')
  @Delete('customers/:id/location')
  clear(@Param('id', ParseUUIDPipe) id: string) {
    return this.locations.clear(id);
  }

  @RequireAnyPermission('customers.edit', 'network.manage')
  @Audit('customer.map_node_set', 'customer')
  @Put('customers/:id/map-node')
  setNode(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(nodeSchema)) b: z.infer<typeof nodeSchema>) {
    return this.locations.setMapNode(id, b.mapNodeId);
  }

  /** Network → map: where customers are offline or reporting problems, grouped by area. */
  @RequirePermissions('network.view')
  @Get('network/outage-areas')
  outageAreas(@CurrentStaff() s: StaffPrincipal) {
    return this.locations.outageAreas({ withNames: s.permissions.has('customers.search') });
  }
}
