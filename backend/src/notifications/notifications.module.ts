import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { BroadcastsController } from './broadcasts.controller';
import { BroadcastsService } from './broadcasts.service';
import { TemplatesController } from '../messaging/templates.controller';
import { MessagingCreditsController } from '../messaging/messaging-credits.controller';
import { SmsGatewaysController } from '../messaging/gateways/sms-gateways.controller';
import { SmsWebhooksController } from '../messaging/gateways/sms-webhooks.controller';
import { SmsGatewaysService } from '../messaging/gateways/sms-gateways.service';
import { InboundSmsService } from '../messaging/gateways/inbound-sms.service';

@Module({
  controllers: [NotificationsController, BroadcastsController, TemplatesController, MessagingCreditsController, SmsGatewaysController, SmsWebhooksController],
  providers: [BroadcastsService, SmsGatewaysService, InboundSmsService],
})
export class NotificationsModule {}
