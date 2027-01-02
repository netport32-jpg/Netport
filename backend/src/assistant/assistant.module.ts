import { AiSwitchService } from './ai-switch.service';
import { Global, Module } from '@nestjs/common';
import { env } from '../config/env';
import { ConnectionCheckModule } from '../connection-check/connection-check.module';
import { CustomersModule } from '../customers/customers.module';
import { JobsModule } from '../jobs/jobs.module';
import { PaymentsModule } from '../payments/payments.module';
import { TicketsModule } from '../tickets/tickets.module';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { WaTemplatesController } from '../whatsapp/wa-templates.controller';
import {
  AssistantSettingsController,
  InboxController,
  MyAssistantController,
  PlatformAssistantController,
  WhatsappController,
} from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AssistantCreditsService } from './credits.service';
import { MockAgentProvider } from './mock.provider';
import { AgentModelProvider, AnthropicProvider } from './provider';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeService } from './knowledge.service';
import { OpenAiCompatProvider } from './openai-compat.provider';
import { RoutingProvider } from './routing.provider';
import { AssistantTools } from './tools';
import { WhatsappWebhookController } from './whatsapp-webhook.controller';

/** Support assistant, WhatsApp channel and human inbox (§9.3, §19). */
@Global()
@Module({
  imports: [CustomersModule, PaymentsModule, TicketsModule, JobsModule, ConnectionCheckModule],
  controllers: [KnowledgeController, AssistantSettingsController, WhatsappController, InboxController, MyAssistantController, PlatformAssistantController, WhatsappWebhookController, WaTemplatesController],
  providers: [
    AssistantService,
    AiSwitchService,
    AssistantCreditsService,
    AssistantTools,
    WhatsappService,
    MockAgentProvider,
    AnthropicProvider,
    OpenAiCompatProvider,
    KnowledgeService,
    {
      provide: AgentModelProvider,
      useFactory: (mock: MockAgentProvider, real: AnthropicProvider, compat: OpenAiCompatProvider, ai: AiSwitchService) => new RoutingProvider(env.ASSISTANT_DRIVER === 'mock' ? mock : real, compat, () => ai.assertOn()),
      inject: [MockAgentProvider, AnthropicProvider, OpenAiCompatProvider, AiSwitchService],
    },
  ],
  exports: [AssistantService, AssistantCreditsService, WhatsappService, AgentModelProvider],
})
export class AssistantModule {}
