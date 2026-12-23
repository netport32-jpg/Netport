import { Global, Module } from '@nestjs/common';
import { DataExportService } from './data-export.service';
import { RecycleService } from './recycle.service';
import { WorkspaceController } from './workspace.controller';

@Global()
@Module({
  controllers: [WorkspaceController],
  providers: [DataExportService, RecycleService],
  exports: [DataExportService, RecycleService],
})
export class WorkspaceModule {}
