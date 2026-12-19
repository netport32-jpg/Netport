import { Module } from '@nestjs/common';
import { NetworkModule } from '../network/network.module';
import { StatusController } from './status.controller';
import { StatusService } from './status.service';

@Module({ imports: [NetworkModule], controllers: [StatusController], providers: [StatusService] })
export class StatusModule {}
