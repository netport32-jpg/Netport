import { Module } from '@nestjs/common';
import { AlertsController } from '../alerts/alerts.controller';
import { SignalsService } from '../alerts/signals.service';
import { WatchService } from '../alerts/watch.service';
import { MarketingModule } from '../marketing/marketing.module';
import { PlatformModule } from '../platform/platform.module';
import { WhatsNewModule } from '../whats-new/whats-new.module';
import { ConnectionsModule } from '../connections/connections.module';
import { CustomersModule } from '../customers/customers.module';
import { TaxModule } from '../tax/tax.module';
import { WorkerHost } from './worker.host';

@Module({
  imports: [MarketingModule, PlatformModule, WhatsNewModule, ConnectionsModule, CustomersModule, TaxModule],
  controllers: [AlertsController],
  providers: [WorkerHost, WatchService, SignalsService],
  exports: [WorkerHost, WatchService, SignalsService],
})
export class WorkerModule {}
