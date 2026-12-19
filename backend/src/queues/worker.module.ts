import { Module } from '@nestjs/common';
import { PlatformModule } from '../platform/platform.module';
import { WhatsNewModule } from '../whats-new/whats-new.module';
import { WorkerHost } from './worker.host';

@Module({
  imports: [PlatformModule, WhatsNewModule],
  providers: [WorkerHost],
  exports: [WorkerHost],
})
export class WorkerModule {}
