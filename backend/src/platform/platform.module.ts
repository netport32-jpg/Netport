import { Module } from '@nestjs/common';
import { PlatformController } from './platform.controller';
import { DemoIspsService } from './demo-isps.service';
import { ProblemsService } from './problems.service';
import { PlatformService } from './platform.service';
import { PublicPricingController } from './public-pricing.controller';
import { PlatformReceivingService } from './platform-receiving.service';
import { PlatformPaymentsService } from './platform-payments.service';
import { PlatformLifecycleService } from './platform-lifecycle.service';
import { SaasInvoicingService } from './saas-invoicing.service';
import { RetentionService } from './retention.service';
import { RecordKeepingService } from './record-keeping.service';
import { CustomerHoldController, PlatformRecordsController } from './record-keeping.controller';
import { SaasOpsService } from './saas-ops.service';
import { SaasBillingController } from './saas-billing.controller';
import { PlatformPaystackWebhookController } from './platform-paystack-webhook.controller';
import { AssistantCreditsService } from '../assistant/credits.service';
import { PlatformResaleController } from './platform-resale.controller';
import { BusinessDashboardController } from './business-dashboard.controller';
import { BusinessDashboardService } from './business-dashboard.service';
import { PlatformInsightsService } from './platform-insights.service';
import { IspClosingController, PlatformClosingController } from './isp-closing.controller';
import { IspClosingService } from './isp-closing.service';
import { SmsStockService } from './sms-stock.service';

@Module({
  controllers: [PublicPricingController, PlatformController, SaasBillingController, PlatformPaystackWebhookController, PlatformResaleController, BusinessDashboardController, IspClosingController, PlatformClosingController, PlatformRecordsController, CustomerHoldController],
  providers: [DemoIspsService, ProblemsService, IspClosingService, RetentionService, RecordKeepingService, SaasInvoicingService, SaasOpsService, PlatformService, PlatformReceivingService, PlatformPaymentsService, PlatformLifecycleService, AssistantCreditsService, PlatformInsightsService, SmsStockService, BusinessDashboardService],
  exports: [RetentionService, SaasInvoicingService, SaasOpsService, PlatformService, PlatformReceivingService, PlatformPaymentsService, PlatformLifecycleService, SmsStockService],
})
export class PlatformModule {}
