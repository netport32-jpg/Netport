import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { ReferralsController } from './referrals.controller';
import { ReferralRewardsService } from './referral-rewards.service';
import { ReferralsService } from './referrals.service';
import { VouchersController } from './vouchers.controller';
import { VouchersService } from './vouchers.service';

/** Requires PaymentHooks and BillingService to be exported by a global module. OffersService lives in BillingModule. */
@Module({
  imports: [CustomersModule],
  controllers: [CampaignsController, ReferralsController, VouchersController],
  providers: [CampaignsService, ReferralRewardsService, ReferralsService, VouchersService],
  exports: [ReferralsService, ReferralRewardsService],
})
export class MarketingModule {}
