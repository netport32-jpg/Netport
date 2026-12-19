import { Global, Module } from '@nestjs/common';
import { TwaController } from './twa.controller';
import { TwaService } from './twa.service';

@Global()
@Module({ controllers: [TwaController], providers: [TwaService], exports: [TwaService] })
export class TwaModule {}
