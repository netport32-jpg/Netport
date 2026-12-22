import { Module } from '@nestjs/common';
import { PlatformController } from './platform.controller';
import { PlatformService } from './platform.service';
import { PlatformReceivingService } from './platform-receiving.service';
import { PlatformPaymentsService } from './platform-payments.service';
import { PlatformLifecycleService } from './platform-lifecycle.service';
import { SaasInvoicingService } from './saas-invoicing.service';
import { RetentionService } from './retention.service';
import { SaasOpsService } from './saas-ops.service';
import { SaasBillingController } from './saas-billing.controller';
import { PlatformPaystackWebhookController } from './platform-paystack-webhook.controller';

@Module({
  controllers: [PlatformController, SaasBillingController, PlatformPaystackWebhookController],
  providers: [RetentionService, SaasInvoicingService, SaasOpsService, PlatformService, PlatformReceivingService, PlatformPaymentsService, PlatformLifecycleService],
  exports: [RetentionService, SaasInvoicingService, SaasOpsService, PlatformService, PlatformReceivingService, PlatformPaymentsService, PlatformLifecycleService],
})
export class PlatformModule {}
