import { Global, Module } from '@nestjs/common';
import { DevicesService } from './devices.service';
import { DeviceSessionsService } from './device-sessions.service';
import { PortalService } from './portal.service';
import { PortalController } from './portal.controller';
import { PortalThemesController } from './portal-themes.controller';
import { DevicesController } from './devices.controller';

/** Hotspot (MASTER_PLAN §5, §30.1): captive portal, device binding, portal themes. */
@Global()
@Module({
  controllers: [PortalController, PortalThemesController, DevicesController],
  providers: [DevicesService, DeviceSessionsService, PortalService],
  exports: [DevicesService, DeviceSessionsService, PortalService],
})
export class HotspotModule {}
