import { Module } from '@nestjs/common';
import { PlatformSupportAccessController, SupportAccessController } from './support-access.controller';
import { SupportAccessService } from './support-access.service';

@Module({ controllers: [SupportAccessController, PlatformSupportAccessController], providers: [SupportAccessService] })
export class SupportAccessModule {}
