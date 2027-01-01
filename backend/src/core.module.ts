import { Global, Module } from '@nestjs/common';
import { isTest } from './config/env';
import { DatabaseService } from './database/database.service';
import { AuditService } from './audit/audit.service';
import { AlertsService } from './alerts/alerts.service';
import { CustomDomainsService } from './tenancy/custom-domains.service';
import { VercelDomainsService } from './tenancy/vercel-domains.service';
import { TenantResolver } from './tenancy/tenant-resolver.service';
import { MessagingCreditsService } from './messaging/messaging-credits.service';
import { MessagingService } from './messaging/messaging.service';
import { WaTemplatesService } from './whatsapp/wa-templates.service';
import { TemplatesService } from './messaging/templates.service';
import { SmsGatewayClient } from './messaging/gateways/gateway.client';
import { SmsRouter } from './messaging/gateways/sms-router.service';
import { PlatformSmsService } from './messaging/gateways/platform-sms.service';
import { DeliveryResultsService } from './messaging/gateways/delivery-results.service';
import { WalletWarningsService } from './messaging/wallet-warnings.service';
import { ConsentService } from './messaging/consent.service';
import { EmailGuardService } from './messaging/email-guard.service';
import { EmailSender, SmsSender, emailSenderFromEnv, smsSenderFromEnv } from './messaging/senders';
import { BullQueueService, InMemoryQueueService, QueueService } from './queues/queue.service';

/** Cross-cutting providers available to every feature module. */
@Global()
@Module({
  providers: [
    DatabaseService,
    AuditService,
    AlertsService,
    VercelDomainsService,
    CustomDomainsService,
    TenantResolver,
    TemplatesService,
    MessagingCreditsService,
    SmsGatewayClient,
    SmsRouter,
    PlatformSmsService,
    DeliveryResultsService,
    WalletWarningsService,
    ConsentService,
    EmailGuardService,
    MessagingService,
    WaTemplatesService,
    { provide: SmsSender, useFactory: smsSenderFromEnv },
    { provide: EmailSender, useFactory: emailSenderFromEnv },
    { provide: QueueService, useClass: isTest ? InMemoryQueueService : BullQueueService },
  ],
  exports: [
    DatabaseService,
    AuditService,
    AlertsService,
    VercelDomainsService,
    CustomDomainsService,
    TenantResolver,
    TemplatesService,
    MessagingCreditsService,
    SmsGatewayClient,
    SmsRouter,
    PlatformSmsService,
    DeliveryResultsService,
    WalletWarningsService,
    ConsentService,
    EmailGuardService,
    MessagingService,
    WaTemplatesService,
    SmsSender,
    EmailSender,
    QueueService,
  ],
})
export class CoreModule {}
