import { Module } from '@nestjs/common';
import { PlatformController } from './platform.controller';
import { PlatformService } from './platform.service';
import { PublicPricingController } from './public-pricing.controller';
import { PlatformReceivingService } from './platform-receiving.service';
import { PlatformPaymentsService } from './platform-payments.service';
import { PlatformLifecycleService } from './platform-lifecycle.service';
import { SaasInvoicingService } from './saas-invoicing.service';
import { RetentionService } from './retention.service';
import { SaasOpsService } from './saas-ops.service';
import { SaasBillingController } from './saas-billing.controller';
import { PlatformPaystackWebhookController } from './platform-paystack-webhook.controller';
import { AssistantCreditsService } from '../assistant/credits.service';
import { PlatformResaleController } from './platform-resale.controller';
import { PlatformInsightsService } from './platform-insights.service';

@Module({
  controllers: [PublicPricingController, PlatformController, SaasBillingController, PlatformPaystackWebhookController, PlatformResaleController],
  providers: [RetentionService, SaasInvoicingService, SaasOpsService, PlatformService, PlatformReceivingService, PlatformPaymentsService, PlatformLifecycleService, AssistantCreditsService, PlatformInsightsService],
  exports: [RetentionService, SaasInvoicingService, SaasOpsService, PlatformService, PlatformReceivingService, PlatformPaymentsService, PlatformLifecycleService],
})
export class PlatformModule {}
