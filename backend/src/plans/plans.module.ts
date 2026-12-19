import { Global, Module } from '@nestjs/common';
import { PlansController } from './plans.controller';
import { PackageCatalogService } from './package-catalog.service';

@Global()
@Module({
  controllers: [PlansController],
  providers: [PackageCatalogService],
  exports: [PackageCatalogService],
})
export class PlansModule {}
