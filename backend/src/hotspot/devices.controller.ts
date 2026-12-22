import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { listOf } from '../common/pagination';
import { zBody } from '../common/zod.pipe';
import { DatabaseService } from '../database/database.service';
import { DeviceSessionsService } from './device-sessions.service';
import { DevicesService, toDeviceDto } from './devices.service';

const labelBody = z.object({ label: z.string().trim().max(40).nullable() }).strict();

/** Hotspot devices (§5.3): staff manage any customer's, subscribers their own. */
@Controller()
export class DevicesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly devices: DevicesService,
    private readonly sessions: DeviceSessionsService,
  ) {}

  @RequirePermissions('customers.search')
  @Get('customers/:id/devices')
  async forCustomer(@Param('id', ParseUUIDPipe) id: string) {
    return listOf((await this.db.tx((tx) => this.devices.list(tx, id))).map((d) => toDeviceDto(d)));
  }

  @RequirePermissions('customers.edit')
  @Audit('customer.device_remove', 'customer')
  @Delete('customers/:id/devices/:deviceId')
  async removeForCustomer(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Param('deviceId', ParseUUIDPipe) deviceId: string) {
    const gone = await this.db.tx((tx) => this.devices.remove(tx, id, deviceId));
    await this.sessions.kick(s.tenantId, gone.mac);
    return { removed: true };
  }

  @Principals('subscriber')
  @Get('me/devices')
  async mine(@CurrentSubscriber() p: SubscriberPrincipal) {
    return listOf((await this.db.tx((tx) => this.devices.list(tx, p.id))).map((d) => toDeviceDto(d)));
  }

  @Principals('subscriber')
  @Patch('me/devices/:deviceId')
  async rename(@CurrentSubscriber() p: SubscriberPrincipal, @Param('deviceId', ParseUUIDPipe) deviceId: string, @Body(zBody(labelBody)) b: z.infer<typeof labelBody>) {
    return toDeviceDto(await this.db.tx((tx) => this.devices.rename(tx, p.id, deviceId, b.label || null)));
  }

  @Principals('subscriber')
  @Delete('me/devices/:deviceId')
  async removeMine(@CurrentSubscriber() p: SubscriberPrincipal, @Param('deviceId', ParseUUIDPipe) deviceId: string) {
    const gone = await this.db.tx((tx) => this.devices.remove(tx, p.id, deviceId));
    await this.sessions.kick(p.tenantId, gone.mac);
    return { removed: true };
  }
}
