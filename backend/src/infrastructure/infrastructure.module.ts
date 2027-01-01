import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { EquipmentCollectionsController } from './equipment-collections.controller';
import { EquipmentCollectionsService } from './equipment-collections.service';
import { InfrastructureController } from './infrastructure.controller';
import { InfrastructureService } from './infrastructure.service';

/** Network map (sites, fibre routes, splitters), the equipment register and equipment to collect. */
@Module({
  imports: [JobsModule],
  controllers: [EquipmentCollectionsController, InfrastructureController],
  providers: [EquipmentCollectionsService, InfrastructureService],
})
export class InfrastructureModule {}
