import { Global, Module } from '@nestjs/common';
import { DataExportService } from './data-export.service';
import { RecycleService } from './recycle.service';
import { LiveController } from './live.controller';
import { LiveService } from './live.service';
import { WorkspaceController } from './workspace.controller';

@Global()
@Module({
  controllers: [WorkspaceController, LiveController],
  providers: [DataExportService, RecycleService, LiveService],
  exports: [DataExportService, RecycleService],
})
export class WorkspaceModule {}
