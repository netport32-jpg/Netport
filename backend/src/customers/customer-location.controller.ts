import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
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
const requestSchema = z.object({ ticketId: z.uuid().nullable().optional() }).strict();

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

  /** Ask the customer to share their home location from the app (support, technicians, front desk). */
  @RequireAnyPermission('customers.edit', 'tickets.respond', 'jobs.manage', 'jobs.work', 'network.manage')
  @Audit('customer.location_requested', 'customer')
  @HttpCode(200)
  @Post('customers/:id/location-request')
  request(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(requestSchema)) b: z.infer<typeof requestSchema>) {
    return this.locations.requestFromCustomer(s, id, b.ticketId);
  }

  /** Network → map: where customers are offline or reporting problems, grouped by area. */
  @RequirePermissions('network.view')
  @Get('network/outage-areas')
  outageAreas(@CurrentStaff() s: StaffPrincipal) {
    return this.locations.outageAreas({ withNames: s.permissions.has('customers.search') });
  }
}
