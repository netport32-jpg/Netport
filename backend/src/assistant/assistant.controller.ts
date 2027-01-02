import { AiSwitchService } from './ai-switch.service';
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentOwner, CurrentStaff, CurrentSubscriber, Principals, RequireAnyPermission, RequirePermissions, RequireStepUp, PlatformRoles } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { PlatformOwnerPrincipal, StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { AssistantService } from './assistant.service';
import { AssistantCreditsService } from './credits.service';
import { AI_PROVIDER_IDS } from './ai-providers';
import type { AiProvider } from '../database/schema';

const settingsSchema = z
  .object({
    enabled: z.boolean(),
    answerWhatsapp: z.boolean(),
    answerApp: z.boolean(),
    tier: z.enum(['standard', 'advanced']),
    keyMode: z.enum(['managed', 'byo']),
    byoProvider: z.enum(AI_PROVIDER_IDS as [AiProvider, ...AiProvider[]]),
    // Checked against the chosen provider's key shape in the service.
    byoKey: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_.-]{20,300}$/, 'That does not look like an API key')
      .nullable(),
    byoModel: z.string().trim().max(100).nullable(),
    persona: z.string().trim().max(60),
    instructions: z.string().trim().max(2000),
    monthlyCapCredits: z.number().int().min(100).max(100_000_000).nullable(),
    conversationCapCredits: z.number().int().min(50).max(1_000_000),
    retentionDays: z.number().int().min(7).max(730),
    /** Answers greetings and fixed choices on WhatsApp without the AI. */
    welcomeMenu: z
      .object({
        enabled: z.boolean(),
        greeting: z.string().trim().max(1000),
        items: z
          .array(
            z
              .object({
                title: z.string().trim().min(1).max(24),
                action: z.enum(['answer', 'ask', 'agent']),
                answer: z.string().trim().max(1500).optional(),
              })
              .strict()
              .refine((i) => i.action !== 'answer' || !!i.answer, { message: 'Write the reply for this option', path: ['answer'] }),
          )
          .max(10),
      })
      .strict(),
  })
  .partial()
  .strict();

const inboxQuery = zPageQuery
  .extend({
    view: z.enum(['open', 'waiting', 'mine', 'closed']).default('open'),
    channel: z.enum(['whatsapp', 'app']).optional(),
    search: z.string().trim().max(80).optional(),
  })
  .strict();

const waPhone = z.string().trim().regex(/^\+?\d{9,15}$/, 'Use the full number, e.g. +254712345678');
const providerConnectSchema = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('dialog360'), apiKey: z.string().trim().min(10).max(300), displayPhone: waPhone }).strict(),
  z.object({ provider: z.literal('twilio'), accountSid: z.string().trim().regex(/^AC[0-9a-fA-F]{32}$/, 'Account SID starts with AC'), authToken: z.string().trim().min(16).max(100), fromNumber: waPhone }).strict(),
]);
const connectSchema = z
  .object({
    code: z.string().min(10).max(2000),
    wabaId: z.string().regex(/^\d{5,25}$/),
    phoneNumberId: z.string().regex(/^\d{5,25}$/),
    businessId: z.string().regex(/^\d{5,25}$/).optional(),
  })
  .strict();

const replySchema = z.object({ body: z.string().trim().min(1).max(4000) }).strict();
const chatSchema = z.object({ text: z.string().trim().min(1).max(2000) }).strict();

/** Assistant set-up and the usage dashboard (§19.2). */
@Controller('assistant')
export class AssistantSettingsController {
  constructor(
    private readonly assistant: AssistantService,
    private readonly credits: AssistantCreditsService,
  ) {}

  @RequireAnyPermission('assistant.manage', 'inbox.view')
  @Get('settings')
  settings(@CurrentStaff() s: StaffPrincipal) {
    return this.assistant.settings(s.tenantId);
  }

  @RequirePermissions('assistant.manage')
  @Audit('assistant.settings', 'assistant_settings')
  @Patch('settings')
  update(@CurrentStaff() s: StaffPrincipal, @Body(zBody(settingsSchema)) b: z.infer<typeof settingsSchema>) {
    return this.assistant.updateSettings(s.tenantId, b);
  }

  @RequirePermissions('assistant.manage')
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Post('settings/test-key')
  testKey(@CurrentStaff() s: StaffPrincipal) {
    return this.assistant.testKey(s.tenantId);
  }

  @RequirePermissions('assistant.manage')
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Get('settings/provider-models')
  providerModels(@CurrentStaff() s: StaffPrincipal) {
    return this.assistant.providerModels(s.tenantId);
  }

  @RequireAnyPermission('assistant.manage', 'inbox.view')
  @Get('usage')
  usage(@CurrentStaff() s: StaffPrincipal, @Query(zBody(z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).strict())) q: { days: number }) {
    return this.assistant.usageReport(s.tenantId, q.days);
  }

  @RequirePermissions('assistant.manage')
  @Get('credits/ledger')
  ledger(@CurrentStaff() s: StaffPrincipal) {
    return this.credits.ledger(s.tenantId);
  }
}

/** The ISP's WhatsApp number (Embedded Signup, §19.1). */
@Controller('whatsapp')
export class WhatsappController {
  constructor(private readonly whatsapp: WhatsappService) {}

  @RequireAnyPermission('assistant.manage', 'inbox.view')
  @Get()
  status(@CurrentStaff() s: StaffPrincipal) {
    return this.whatsapp.status(s.tenantId);
  }

  @RequirePermissions('assistant.manage')
  @RequireStepUp()
  @Audit('whatsapp.connect', 'whatsapp_connection')
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Post('connect')
  connect(@CurrentStaff() s: StaffPrincipal, @Body(zBody(connectSchema)) b: z.infer<typeof connectSchema>) {
    return this.whatsapp.connect(s.tenantId, s.id, b);
  }

  /** A number the ISP already has at 360dialog or Twilio (instead of Meta's Embedded Signup). */
  @RequirePermissions('assistant.manage')
  @RequireStepUp()
  @Audit('whatsapp.connect_provider', 'whatsapp_connection')
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Post('connect-provider')
  connectProvider(@CurrentStaff() s: StaffPrincipal, @Body(zBody(providerConnectSchema)) b: z.infer<typeof providerConnectSchema>) {
    return this.whatsapp.connectProvider(s.tenantId, s.id, b);
  }

  @RequirePermissions('assistant.manage')
  @RequireStepUp()
  @Audit('whatsapp.disconnect', 'whatsapp_connection')
  @Delete()
  disconnect(@CurrentStaff() s: StaffPrincipal) {
    return this.whatsapp.disconnect(s.tenantId);
  }
}

/** The human console (§9.3): every WhatsApp and in-app conversation, take over, hand back. */
@Controller('inbox')
export class InboxController {
  constructor(private readonly assistant: AssistantService) {}

  @RequirePermissions('inbox.view')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal, @Query(zBody(inboxQuery)) q: z.infer<typeof inboxQuery>) {
    return this.assistant.inbox(s, q);
  }

  @RequirePermissions('inbox.view')
  @Get('customers/:customerId')
  forCustomer(@Param('customerId', ParseUUIDPipe) customerId: string) {
    return this.assistant.forCustomer(customerId);
  }

  @RequirePermissions('inbox.view')
  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.assistant.detail(id);
  }

  @RequirePermissions('inbox.reply')
  @Audit('inbox.take', 'assistant_conversation')
  @Post(':id/take')
  take(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.assistant.take(s, id);
  }

  @RequirePermissions('inbox.reply')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post(':id/reply')
  reply(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(replySchema)) b: { body: string }) {
    return this.assistant.reply(s, id, b.body);
  }

  @RequirePermissions('inbox.reply')
  @Audit('inbox.release', 'assistant_conversation')
  @Post(':id/release')
  release(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.assistant.release(s, id);
  }

  @RequirePermissions('inbox.reply')
  @Audit('inbox.close', 'assistant_conversation')
  @Post(':id/close')
  close(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.assistant.close(s, id);
  }
}

/** In-app chat (§19.4): same agent and history rules as WhatsApp. */
@Principals('subscriber')
@Controller('me/assistant')
export class MyAssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get()
  chat(@CurrentSubscriber() sub: SubscriberPrincipal, @Query(zBody(z.object({ after: z.coerce.number().int().min(0).default(0) }).strict())) q: { after: number }) {
    return this.assistant.myChat(sub.tenantId, sub.id, q.after);
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('messages')
  async send(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(chatSchema)) b: { text: string }) {
    await this.assistant.intake({ tenantId: sub.tenantId, channel: 'app', customerId: sub.id, text: b.text });
    return this.assistant.myChat(sub.tenantId, sub.id);
  }
}

const switchSchema = z.object({ reason: z.string().trim().min(5, 'Say why in a few words').max(500) }).strict();

/** Platform console: AI spend per ISP and manual top-ups (§9.4). */
@Principals('platform_owner')
@Controller('platform/assistant')
export class PlatformAssistantController {
  constructor(
    private readonly credits: AssistantCreditsService,
    private readonly ai: AiSwitchService,
  ) {}

  @Get('switch')
  aiSwitch() {
    return this.ai.get();
  }

  /** Off needs no second step: in an emergency it must work at once. On again does. */
  @Audit('assistant.all_off', 'platform')
  @HttpCode(200)
  @Post('switch/off')
  allOff(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(switchSchema)) b: z.infer<typeof switchSchema>) {
    return this.ai.set(true, b.reason, o);
  }

  @RequireStepUp()
  @Audit('assistant.all_on', 'platform')
  @HttpCode(200)
  @Post('switch/on')
  allOn(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(switchSchema)) b: z.infer<typeof switchSchema>) {
    return this.ai.set(false, b.reason, o);
  }

  @Get('usage')
  usage() {
    return this.credits.platformSummary();
  }

  @Audit('assistant.credit', 'assistant_balance')
  @PlatformRoles('finance')
  @Post('tenants/:id/credit')
  credit(
    @CurrentOwner() o: PlatformOwnerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ credits: z.number().int().min(-10_000_000).max(10_000_000).refine((v) => v !== 0), note: z.string().trim().max(200).optional() }).strict()))
    b: { credits: number; note?: string },
  ) {
    return this.credits.adjust(id, b.credits, b.credits > 0 ? 'topup' : 'adjustment', o.id, b.note);
  }
}
