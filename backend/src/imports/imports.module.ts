import { Global, Module } from '@nestjs/common';
import { CustomFieldsService } from './custom-fields.service';
import { CustomFieldsController, ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';

/** Mapping importer, custom fields and legacy references (MASTER_PLAN §25). Global: customers validate custom fields. */
@Global()
@Module({
  controllers: [CustomFieldsController, ImportsController],
  providers: [CustomFieldsService, ImportsService],
  exports: [CustomFieldsService],
})
export class ImportsModule {}
