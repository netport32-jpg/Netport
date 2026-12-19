import { Global, Module } from '@nestjs/common';
import { RadiusController } from './radius.controller';
import { RadiusService } from './radius.service';

/** Global: the access worker asks it what a live session should get (CoA after a package change). */
@Global()
@Module({ controllers: [RadiusController], providers: [RadiusService], exports: [RadiusService] })
export class RadiusModule {}
