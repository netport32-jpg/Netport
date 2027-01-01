import { Global, Module, forwardRef } from '@nestjs/common';
import { OffersService } from '../marketing/offers.service';
import { PlatformModule } from '../platform/platform.module';
import { BillingService } from './billing.service';
import { BillingCycleProcessor } from './billing-cycle.processor';
import { RemindersController } from './reminders.controller';
import { RenewalRemindersService } from './renewal-reminders.service';
import { PauseService } from './pause.service';

@Global()
@Module({
  imports: [forwardRef(() => PlatformModule)],
  controllers: [RemindersController],
  providers: [BillingService, BillingCycleProcessor, OffersService, RenewalRemindersService, PauseService],
  exports: [BillingService, BillingCycleProcessor, OffersService, RenewalRemindersService, PauseService],
})
export class BillingModule {}
