import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module';
import { JobsController, MyJobsController } from './jobs.controller';
import { JobsService } from './jobs.service';

/** Technician jobs (§8.3). Outage tasks come from the incident lifecycle (listener, no import cycle). */
@Module({
  imports: [TenancyModule],
  controllers: [JobsController, MyJobsController],
  providers: [JobsService],
  exports: [JobsService],
})
export class JobsModule {}
