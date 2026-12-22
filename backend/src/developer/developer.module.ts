import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { TicketsModule } from '../tickets/tickets.module';
import { PaymentsModule } from '../payments/payments.module';
import { ApiKeyGuard } from './api-key.guard';
import { DeveloperController } from './developer.controller';
import { DeveloperService } from './developer.service';
import { V1Controller } from './v1.controller';
import { V1Service } from './v1.service';

/** Developer API: API keys, /v1 and webhook settings. Events and sending live in WebhookEventsModule. */
@Module({
  imports: [CustomersModule, TicketsModule, PaymentsModule],
  controllers: [V1Controller, DeveloperController],
  providers: [ApiKeyGuard, V1Service, DeveloperService],
})
export class DeveloperModule {}
