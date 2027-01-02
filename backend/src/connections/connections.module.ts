import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { JobsModule } from '../jobs/jobs.module';
import { MarketingModule } from '../marketing/marketing.module';
import { PlansModule } from '../plans/plans.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { ConnectionPaymentsService } from './connection-payments.service';
import { ConnectionsController } from './connections.controller';
import { ConnectionsService } from './connections.service';
import { MovesController, MyMoveController } from './moves.controller';
import { MovesService } from './moves.service';
import { PublicConnectController } from './public-connect.controller';

/** People who ask to be connected, up to their first payment, and customers moving house. Follows jobs and payments through their listeners. */
@Module({
  imports: [TenancyModule, CustomersModule, JobsModule, MarketingModule, PlansModule],
  controllers: [PublicConnectController, ConnectionsController, MyMoveController, MovesController],
  providers: [ConnectionsService, ConnectionPaymentsService, MovesService],
  exports: [ConnectionsService, ConnectionPaymentsService, MovesService],
})
export class ConnectionsModule {}
