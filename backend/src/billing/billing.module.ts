import { Global, Module, forwardRef } from '@nestjs/common';
import { OffersService } from '../marketing/offers.service';
import { PlatformModule } from '../platform/platform.module';
import { BillingService } from './billing.service';
import { BillingCycleProcessor } from './billing-cycle.processor';
import { RenewalRemindersService } from './renewal-reminders.service';

@Global()
@Module({
  imports: [forwardRef(() => PlatformModule)],
  providers: [BillingService, BillingCycleProcessor, OffersService, RenewalRemindersService],
  exports: [BillingService, BillingCycleProcessor, OffersService, RenewalRemindersService],
})
export class BillingModule {}
