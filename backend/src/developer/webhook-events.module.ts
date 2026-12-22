import { Global, Module } from '@nestjs/common';
import { WebhookEvents } from './webhook-events';
import { WebhookSender } from './webhook-sender.service';

/** No imports on purpose: customers, tickets and payments emit events without a module cycle. */
@Global()
@Module({ providers: [WebhookEvents, WebhookSender], exports: [WebhookEvents, WebhookSender] })
export class WebhookEventsModule {}
