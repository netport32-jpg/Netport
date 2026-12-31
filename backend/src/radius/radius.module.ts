import { Global, Module } from '@nestjs/common';
import { RouterKeysService } from '../network/router-keys.service';
import { RadiusController } from './radius.controller';
import { RadiusService } from './radius.service';
import { PlatformRouterIdentityController, RouterIdentityController } from './router-identity.controller';
import { RouterIdentityService } from './router-identity.service';

/** Global: the access worker asks it what a live session should get (CoA after a package change). */
@Global()
@Module({
  controllers: [RadiusController, RouterIdentityController, PlatformRouterIdentityController],
  providers: [RadiusService, RouterIdentityService, RouterKeysService],
  exports: [RadiusService, RouterIdentityService, RouterKeysService],
})
export class RadiusModule {}
