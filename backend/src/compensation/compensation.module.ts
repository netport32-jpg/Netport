import { Global, Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { CompensationController, ComplianceController } from './compensation.controller';
import { CompensationService } from './compensation.service';
import { ComplianceService } from './compliance.service';

/** Outage credits, targeted compensation and the compliance pack (§8.2, §26). */
@Global()
@Module({
  imports: [CustomersModule],
  controllers: [CompensationController, ComplianceController],
  providers: [CompensationService, ComplianceService],
  exports: [CompensationService],
})
export class CompensationModule {}
