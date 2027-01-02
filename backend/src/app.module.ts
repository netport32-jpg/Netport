import { ResaleModule } from './resale/resale.module';
import { ImportsModule } from './imports/imports.module';
import { HotspotModule } from './hotspot/hotspot.module';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import { LoggerModule } from 'nestjs-pino';
import { isTest } from './config/env';
import { loggerParams } from './logging';
import { getRedis } from './infra/redis';
import { throttlers } from './common/throttle/client-throttle';
import { ResilientThrottlerStorage } from './common/throttle/resilient-storage';
import { CoreModule } from './core.module';
import { AuthModule } from './auth/auth.module';
import { AuthGuard } from './auth/auth.guard';
import { TenancyModule } from './tenancy/tenancy.module';
import { BillingModule } from './billing/billing.module';
import { NetworkModule } from './network/network.module';
import { RadiusModule } from './radius/radius.module';
import { PaymentsModule } from './payments/payments.module';
import { CustomersModule } from './customers/customers.module';
import { StaffModule } from './staff/staff.module';
import { PlatformModule } from './platform/platform.module';
import { TicketsModule } from './tickets/tickets.module';
import { MarketingModule } from './marketing/marketing.module';
import { IncidentsModule } from './incidents/incidents.module';
import { CompensationModule } from './compensation/compensation.module';
import { JobsModule } from './jobs/jobs.module';
import { ConnectionsModule } from './connections/connections.module';
import { UsageModule } from './usage/usage.module';
import { AssistantModule } from './assistant/assistant.module';
import { TwaModule } from './twa/twa.module';
import { EntitlementsModule } from './entitlements/entitlements.module';
import { SupportAccessModule } from './support-access/support-access.module';
import { WorkspaceModule } from './workspace/workspace.module';
import { FeedbackModule } from './feedback/feedback.module';
import { StatusModule } from './status/status.module';
import { WhatsNewModule } from './whats-new/whats-new.module';
import { NotificationsModule } from './notifications/notifications.module';
import { TaxModule } from './tax/tax.module';
import { WorkerModule } from './queues/worker.module';
import { PlansModule } from './plans/plans.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { ConnectionCheckModule } from './connection-check/connection-check.module';
import { InfrastructureModule } from './infrastructure/infrastructure.module';
import { FinanceModule } from './finance/finance.module';
import { DeveloperModule } from './developer/developer.module';
import { WebhookEventsModule } from './developer/webhook-events.module';
import { HealthController } from './health/health.controller';
import { AuditInterceptor } from './audit/audit.interceptor';
import { AllExceptionsFilter } from './common/http-exception.filter';

/** Feature modules, shared by the HTTP app and the worker process. */
export const DOMAIN_MODULES = [
  CoreModule,
  WebhookEventsModule,
  EntitlementsModule,
  AuthModule,
  TenancyModule,
  BillingModule,
  PlansModule,
  NetworkModule,
  RadiusModule,
  HotspotModule,
  ResaleModule,
  ImportsModule,
  PaymentsModule,
  CustomersModule,
  StaffModule,
  PlatformModule,
  TicketsModule,
  MarketingModule,
  NotificationsModule,
  IncidentsModule,
  CompensationModule,
  JobsModule,
  ConnectionsModule,
  UsageModule,
  AssistantModule,
  TwaModule,
  SupportAccessModule,
  WorkspaceModule,
  FeedbackModule,
  StatusModule,
  WhatsNewModule,
  TaxModule,
  WorkerModule,
];

@Module({
  imports: [
    AnalyticsModule,
    InfrastructureModule,
    ConnectionCheckModule,
    FinanceModule,
    DeveloperModule,
    LoggerModule.forRoot(loggerParams),
    ThrottlerModule.forRootAsync({
      useFactory: () => {
        const redis = getRedis();
        return {
          throttlers: throttlers(),
          // Shared counters across instances; in-memory only when Redis is absent (tests).
          storage: redis ? new ResilientThrottlerStorage(new ThrottlerStorageRedisService(redis)) : undefined,
          skipIf: () => isTest,
        };
      },
    }),
    ...DOMAIN_MODULES,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
