import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { JobsModule } from '../jobs/jobs.module';
import { MarketingModule } from '../marketing/marketing.module';
import { PlansModule } from '../plans/plans.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { ConnectionPaymentsService } from './connection-payments.service';
import { ConnectionsController } from './connections.controller';
import { ConnectionsService } from './connections.service';
import { PublicConnectController } from './public-connect.controller';

/** People who ask to be connected, up to their first payment. Follows jobs and payments through their listeners. */
@Module({
  imports: [TenancyModule, CustomersModule, JobsModule, MarketingModule, PlansModule],
  controllers: [PublicConnectController, ConnectionsController],
  providers: [ConnectionsService, ConnectionPaymentsService],
  exports: [ConnectionsService, ConnectionPaymentsService],
})
export class ConnectionsModule {}
