import { Global, Module } from '@nestjs/common';
import { WebhookEvents } from './webhook-events';
import { WebhookSender } from './webhook-sender.service';
import { PushService } from '../notifications/push.service';

/**
 * Outbound delivery shared by the web and worker processes: API webhooks and phone push.
 * No imports on purpose: customers, tickets and payments emit events without a module cycle.
 */
@Global()
@Module({ providers: [WebhookEvents, WebhookSender, PushService], exports: [WebhookEvents, WebhookSender, PushService] })
export class WebhookEventsModule {}
