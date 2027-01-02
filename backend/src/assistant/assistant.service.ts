import { EntitlementsService } from '../entitlements/entitlements.service';
import { notHeld } from '../common/legal-hold';
import type Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { choicesAsText, type InteractiveChoice } from '../whatsapp/interactive';
import { isGreeting, menuChoices, menuIsLive, pickedItem } from './welcome-menu';
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors';
import { runForTenant } from '../common/context';
import { encryptSecret, decryptSecret } from '../common/crypto';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  assistantConversations,
  assistantMessages,
  assistantSettings,
  assistantTurns,
  customers,
  staffUsers,
  tenantBranding,
  tenants,
  type AiProvider,
  type AssistantAuthor,
  type AssistantChannel,
  type ConversationStatus,
  type WelcomeMenu,
} from '../database/schema';
import { QUEUES, QueueService } from '../queues/queue.service';
import { fmtDateTime } from '../usage/documents';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { AiSwitchService } from './ai-switch.service';
import { AssistantCreditsService } from './credits.service';
import { buildSystemPrompt } from './prompt';
import { AgentModelProvider } from './provider';
import { AI_PROVIDER_IDS, AI_PROVIDERS, MODEL_NAME } from './ai-providers';
import { OpenAiCompatProvider } from './openai-compat.provider';
import { addUsage, ZERO_USAGE, type TokenUsage } from './pricing';
import { AssistantTools, TOOL_DEFINITIONS, type ToolContext } from './tools';

/** Model calls per customer turn (tool round-trips included) before a person takes over. */
const MAX_STEPS = 8;
/** Customer turns answered in one job before yielding (new messages re-enqueue). */
const MAX_ROUNDS = 4;
/**
 * Worker lease, renewed before every model call. It must outlast one call with the SDK's two
 * retries, or a second worker would answer the same conversation.
 */
const LEASE_MS = env.ASSISTANT_HTTP_TIMEOUT_MS * 3 + 60_000;
const LEASE_POLL_MS = 3000;
/** Keep checking until a crashed worker's lease has certainly run out. */
const LEASE_MAX_POLLS = Math.ceil(LEASE_MS / LEASE_POLL_MS) + 10;
/** An unanswered customer message this old means a worker died on it: a person takes over. */
const STUCK_AFTER_MS = LEASE_MS + 5 * 60_000;
const WHATSAPP_WINDOW_MS = 24 * 3_600_000;
const IDLE_CLOSE = sql`interval '24 hours'`;

/**
 * Deterministic backstop for the "must hand off" rule (§9.3): refunds, legal and regulator
 * mentions go to a person even if the model doesn't call handoff_to_human.
 */
const MUST_HANDOFF = /\b(refunds?|money back|rudish\w*|lawyer|advocate|wakili|court|mahakama|sue|kesi|regulator|communications authority|\bca\b|odpc|polisi|police)\b/i;

export const HANDOFF_LABEL: Record<string, string> = {
  customer_request: 'customer asked for a person',
  staff_takeover: 'a colleague stepped in',
  angry: 'customer is upset',
  refund_or_compensation: 'refund or compensation request',
  legal_or_regulator: 'legal or regulator mention',
  threat: 'threat',
  cannot_resolve: 'assistant could not resolve it',
  identity_failed: 'identity could not be verified',
  must_handoff: 'refund, legal or regulator mention',
  refusal: 'assistant declined the request',
  assistant_error: 'assistant error',
  loop_limit: 'assistant took too many steps',
  no_credits: 'assistant credits ran out',
  monthly_cap: 'monthly assistant budget reached',
  conversation_cap: 'conversation budget reached',
  assistant_off: 'assistant is off for this channel',
  ai_paused: 'NetPort paused AI for all ISPs',
  other: 'other',
};

/** Stop reasons whose assistant turn is complete and can be sent back as history. */
const REPLAYABLE = new Set<string>(['tool_use', 'end_turn', 'stop_sequence', 'pause_turn']);

/** Results for tool calls a crashed worker never answered; the API needs one per call. */
export function unansweredToolResults(history: Anthropic.Beta.BetaMessageParam[]): Anthropic.Beta.BetaToolResultBlockParam[] {
  const last = history[history.length - 1];
  if (last?.role !== 'assistant' || typeof last.content === 'string') return [];
  return last.content
    .filter((b): b is Anthropic.Beta.BetaToolUseBlockParam => b.type === 'tool_use')
    .map((b) => ({ type: 'tool_result', tool_use_id: b.id, is_error: true, content: JSON.stringify({ error: 'INTERRUPTED', message: 'This was interrupted; its outcome is unknown. Check before repeating it.' }) }));
}

/** Used when the ISP turned the welcome menu on without writing its own greeting. */
const DEFAULT_GREETING = 'Hello! How can we help you today? Pick an option below.';

const CANNED = {
  handoff: "I've passed this to a colleague, who will reply here shortly.",
  error: "Sorry, something went wrong on our side. A colleague will reply here shortly.",
};

export interface IntakeInput {
  tenantId: string;
  channel: AssistantChannel;
  text: string;
  waPhone?: string;
  waName?: string | null;
  /** In-app: the signed-in subscriber. */
  customerId?: string;
  externalId?: string;
}

type ConversationRow = typeof assistantConversations.$inferSelect;
type MessageRow = typeof assistantMessages.$inferSelect;
type SettingsRow = typeof assistantSettings.$inferSelect;

export interface SettingsPatch {
  enabled?: boolean;
  answerWhatsapp?: boolean;
  answerApp?: boolean;
  tier?: 'standard' | 'advanced';
  keyMode?: 'managed' | 'byo';
  byoProvider?: AiProvider;
  byoKey?: string | null;
  byoModel?: string | null;
  persona?: string;
  instructions?: string;
  monthlyCapCredits?: number | null;
  conversationCapCredits?: number;
  retentionDays?: number;
  welcomeMenu?: WelcomeMenu;
}

/** Models an ISP may pick. A model joins this list only after the agent eval (§19.2). */
export function eligibleModels(): { id: string; label: string }[] {
  return [
    { id: env.ASSISTANT_STANDARD_MODEL, label: 'Standard (fast, low cost)' },
    { id: env.ASSISTANT_ADVANCED_MODEL, label: 'Advanced (best quality)' },
  ];
}

function modelFor(s: SettingsRow): string {
  if (s.keyMode === 'byo' && s.byoModel) return s.byoModel;
  if (s.keyMode === 'byo' && s.byoProvider !== 'anthropic') return AI_PROVIDERS[s.byoProvider].suggestedModel;
  return s.tier === 'advanced' ? env.ASSISTANT_ADVANCED_MODEL : env.ASSISTANT_STANDARD_MODEL;
}

function usageOf(m: Anthropic.Beta.BetaMessage): TokenUsage {
  return {
    inputTokens: m.usage.input_tokens ?? 0,
    outputTokens: m.usage.output_tokens ?? 0,
    cacheReadTokens: m.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: m.usage.cache_creation_input_tokens ?? 0,
  };
}

/**
 * The support assistant (§9.3, §19): one conversation engine for WhatsApp and in-app chat,
 * human handoff into the /admin inbox, metered per ISP.
 */
@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly queue: QueueService,
    private readonly provider: AgentModelProvider,
    private readonly tools: AssistantTools,
    private readonly credits: AssistantCreditsService,
    private readonly whatsapp: WhatsappService,
    private readonly entitlements: EntitlementsService,
    private readonly compat: OpenAiCompatProvider,
    private readonly ai: AiSwitchService,
  ) {}

  // ---------------------------------------------------------------- settings

  private async settingsRow(tx: Tx, tenantId: string): Promise<SettingsRow> {
    await tx.insert(assistantSettings).values({ tenantId }).onConflictDoNothing();
    const [s] = await tx.select().from(assistantSettings).where(eq(assistantSettings.tenantId, tenantId));
    return s;
  }

  async settings(tenantId: string) {
    const s = await this.db.withTenant(tenantId, (tx) => this.settingsRow(tx, tenantId));
    const bal = await this.credits.balance(tenantId);
    return {
      enabled: s.enabled,
      /** NetPort's own switch over all ISPs; the ISP's choice above is kept. */
      pausedByNetport: await this.ai.isOff(),
      answerWhatsapp: s.answerWhatsapp,
      answerApp: s.answerApp,
      tier: s.tier,
      keyMode: s.keyMode,
      byoProvider: s.byoProvider,
      byoKeySet: !!s.byoKeyEnc,
      byoModel: s.byoModel,
      persona: s.persona,
      instructions: s.instructions,
      monthlyCapCredits: s.monthlyCapCredits,
      conversationCapCredits: s.conversationCapCredits,
      retentionDays: s.retentionDays,
      welcomeMenu: s.welcomeMenu,
      model: modelFor(s),
      models: eligibleModels(),
      providers: AI_PROVIDER_IDS.map((id) => {
        const p = AI_PROVIDERS[id];
        return { id, label: p.label, keyHint: p.keyHint, keysUrl: p.keysUrl, suggestedModel: p.suggestedModel };
      }),
      ...bal,
    };
  }

  async updateSettings(tenantId: string, p: SettingsPatch) {
    await this.db.withTenant(tenantId, async (tx) => {
      const cur = await this.settingsRow(tx, tenantId);
      const provider = p.byoProvider ?? cur.byoProvider;
      const preset = AI_PROVIDERS[provider];
      if (p.byoKey && !preset.keyPattern.test(p.byoKey)) {
        throw unprocessable('BYO_KEY_INVALID', `That does not look like a ${preset.label} API key (it usually starts ${preset.keyHint}).`);
      }
      // A key belongs to one provider: switching provider without a new key forgets the old one.
      const switched = provider !== cur.byoProvider;
      const byoKeyEnc = p.byoKey ? encryptSecret(p.byoKey, tenantId) : p.byoKey === null || switched ? null : cur.byoKeyEnc;
      let byoModel = p.byoModel === undefined ? (switched ? null : cur.byoModel) : p.byoModel;
      if (byoModel) {
        const okModel = provider === 'anthropic' ? eligibleModels().some((m) => m.id === byoModel) : MODEL_NAME.test(byoModel);
        if (!okModel) throw unprocessable('MODEL_NOT_ELIGIBLE', provider === 'anthropic' ? 'Choose one of the listed models' : 'That is not a valid model name');
      }
      if (!byoModel && provider !== 'anthropic') byoModel = preset.suggestedModel;
      if (p.enabled && !cur.enabled) await this.entitlements.assertFeature(tenantId, 'ai_agent');
      const keyMode = p.keyMode ?? cur.keyMode;
      if (keyMode === 'byo' && !byoKeyEnc) throw unprocessable('BYO_KEY_REQUIRED', `Paste your ${preset.label} API key to use your own account`);
      const { byoKey: _drop, ...rest } = p;
      void _drop;
      await tx
        .update(assistantSettings)
        .set({ ...rest, byoProvider: provider, byoModel, keyMode, byoKeyEnc })
        .where(eq(assistantSettings.tenantId, tenantId));
    });
    return this.settings(tenantId);
  }

  /** "Test" for a BYO key: one tiny call on the ISP's own account. */
  async testKey(tenantId: string) {
    const s = await this.db.withTenant(tenantId, (tx) => this.settingsRow(tx, tenantId));
    if (!s.byoKeyEnc) throw unprocessable('BYO_KEY_REQUIRED', 'Save an API key first');
    await this.ai.assertOn();
    try {
      const r = await this.provider.complete({
        model: modelFor(s),
        system: 'Reply with the single word OK.',
        tools: [],
        messages: [{ role: 'user', content: 'Test' }],
        apiKey: decryptSecret(s.byoKeyEnc, tenantId),
        provider: s.byoProvider,
      });
      return { ok: r.stop_reason !== 'refusal', model: r.model };
    } catch (err) {
      return { ok: false, error: (err as Error).message.slice(0, 200) };
    }
  }

  /**
   * One question, one answer, no tools: used for report summaries. Same key, provider and
   * spending limits as the chat assistant; managed AI is paid from assistant credits.
   */
  async oneShot(tenantId: string, system: string, prompt: string): Promise<{ text: string; model: string }> {
    await this.ai.assertOn();
    const s = await this.db.withTenant(tenantId, (tx) => this.settingsRow(tx, tenantId));
    const byo = s.keyMode === 'byo' && !!s.byoKeyEnc;
    const block = await this.db.withTenant(tenantId, (tx) => this.credits.block(tx, tenantId, s.keyMode, s.monthlyCapCredits));
    if (block === 'no_credits') throw unprocessable('NO_AI_CREDITS', 'Top up AI credits (Settings → AI assistant) or add your own AI key to use this.');
    if (block === 'monthly_cap') throw unprocessable('AI_MONTHLY_CAP', 'This month’s AI spending limit is reached. Raise it under AI assistant.');
    const model = byo ? modelFor(s) : env.ASSISTANT_STANDARD_MODEL;
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await this.provider.complete({
        model,
        system,
        tools: [],
        messages: [{ role: 'user', content: prompt }],
        apiKey: byo ? decryptSecret(s.byoKeyEnc!, tenantId) : undefined,
        provider: byo ? s.byoProvider : 'anthropic',
      });
    } catch (err) {
      this.logger.warn({ tenantId, err: (err as Error).message }, 'AI summary failed');
      throw unprocessable('AI_FAILED', byo ? (err as Error).message.slice(0, 200) : 'The AI service did not answer. Try again in a minute.');
    }
    await this.credits.charge(tenantId, null, res.model || model, usageOf(res), byo ? 'byo' : 'managed');
    if (res.stop_reason === 'refusal') throw unprocessable('AI_REFUSED', 'The AI model declined to answer.');
    const text = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (!text) throw unprocessable('AI_FAILED', 'The AI model gave an empty answer. Try again.');
    return { text, model: res.model || model };
  }

  /** Models on the ISP's own account with their chosen provider (non-Anthropic). */
  async providerModels(tenantId: string): Promise<{ models: string[] }> {
    const s = await this.db.withTenant(tenantId, (tx) => this.settingsRow(tx, tenantId));
    const preset = AI_PROVIDERS[s.byoProvider];
    if (!preset.baseUrl) return { models: eligibleModels().map((m) => m.id) };
    if (!s.byoKeyEnc) throw unprocessable('BYO_KEY_REQUIRED', 'Save an API key first');
    try {
      return { models: await this.compat.listModels(preset.baseUrl, decryptSecret(s.byoKeyEnc, tenantId)) };
    } catch (err) {
      throw unprocessable('PROVIDER_ERROR', (err as Error).message);
    }
  }

  // ---------------------------------------------------------------- intake

  /** A customer message arrives (WhatsApp webhook or app). Idempotent on `externalId`. */
  async intake(input: IntakeInput): Promise<{ conversationId: string; seq: number } | null> {
    const text = input.text.trim().slice(0, 4000);
    if (!text) return null;
    const paused = await this.ai.isOff();
    const res = await this.db.withTenant(input.tenantId, async (tx) => {
      if (input.externalId) {
        const [dup] = await tx.select({ id: assistantMessages.id }).from(assistantMessages).where(eq(assistantMessages.externalId, input.externalId));
        if (dup) return null;
      }
      const conv = await this.openConversation(tx, input);
      const [bumped] = await tx
        .update(assistantConversations)
        .set({ lastSeq: sql`${assistantConversations.lastSeq} + 1`, lastMessageAt: new Date(), lastCustomerAt: new Date(), ...(input.waName ? { waName: input.waName.slice(0, 80) } : {}) })
        .where(eq(assistantConversations.id, conv.id))
        .returning();
      await tx.insert(assistantMessages).values({ tenantId: input.tenantId, conversationId: conv.id, seq: bumped.lastSeq, author: 'customer', body: text, externalId: input.externalId ?? null });
      const s = await this.settingsRow(tx, input.tenantId);
      const answers = !paused && s.enabled && (input.channel === 'whatsapp' ? s.answerWhatsapp : s.answerApp);
      // The ISP's welcome menu answers greetings and fixed choices on WhatsApp without the AI.
      const menu = input.channel === 'whatsapp' && bumped.status === 'agent' && menuIsLive(s.welcomeMenu) ? s.welcomeMenu : null;
      if (menu) {
        if (isGreeting(text)) return { conv: bumped, answers, menu: { kind: 'show' as const, menu } };
        const [prev] = await tx
          .select({ body: assistantMessages.body })
          .from(assistantMessages)
          .where(and(eq(assistantMessages.conversationId, bumped.id), eq(assistantMessages.author, 'agent')))
          .orderBy(desc(assistantMessages.seq))
          .limit(1);
        const item = pickedItem(menu, text, prev?.body === choicesAsText(menu.greeting || DEFAULT_GREETING, menuChoices(menu)));
        if (item?.action === 'answer' && item.answer) return { conv: bumped, answers, menu: { kind: 'answer' as const, text: item.answer } };
        if (item?.action === 'agent') return { conv: bumped, answers, menu: { kind: 'agent' as const } };
      }
      if (bumped.status === 'agent' && !answers) await this.toWaitingIn(tx, bumped, paused ? 'ai_paused' : 'assistant_off');
      return { conv: bumped, answers, menu: null };
    });
    if (!res) return null;
    if (res.menu?.kind === 'show') {
      await this.deliver(input.tenantId, res.conv.id, 'agent', res.menu.menu.greeting || DEFAULT_GREETING, { choices: menuChoices(res.menu.menu) });
    } else if (res.menu?.kind === 'answer') {
      await this.deliver(input.tenantId, res.conv.id, 'agent', res.menu.text);
    } else if (res.menu?.kind === 'agent') {
      await this.deliver(input.tenantId, res.conv.id, 'agent', CANNED.handoff);
      await this.toWaiting(input.tenantId, res.conv.id, 'customer_request');
    } else if (res.conv.status === 'agent' && res.answers) {
      await this.enqueueReply(input.tenantId, res.conv.id, res.conv.lastSeq);
    }
    return { conversationId: res.conv.id, seq: res.conv.lastSeq };
  }

  private async openConversation(tx: Tx, input: IntakeInput): Promise<ConversationRow> {
    const match: SQL =
      input.channel === 'whatsapp'
        ? and(eq(assistantConversations.channel, 'whatsapp'), eq(assistantConversations.waPhone, input.waPhone!))!
        : and(eq(assistantConversations.channel, 'app'), eq(assistantConversations.customerId, input.customerId!))!;
    const find = () => tx.select().from(assistantConversations).where(and(match, ne(assistantConversations.status, 'closed'))).for('update');
    const [existing] = await find();
    if (existing) return existing;
    await tx
      .insert(assistantConversations)
      .values({
        tenantId: input.tenantId,
        channel: input.channel,
        waPhone: input.waPhone ?? null,
        waName: input.waName ?? null,
        customerId: input.customerId ?? null,
        identifiedBy: input.customerId ? 'session' : null,
      })
      .onConflictDoNothing();
    const [created] = await find();
    return created;
  }

  /** `key` makes a repeat of the same trigger a no-op; finished jobs keep their id for a while. */
  private async enqueueReply(tenantId: string, conversationId: string, key: string | number, attempt = 0, delay = 0) {
    await this.queue.add(
      QUEUES.assistant,
      'reply',
      { tenantId, conversationId, attempt },
      { jobId: `reply-${conversationId}-${key}-${attempt}`, delay, removeOnComplete: 500, removeOnFail: 500 },
    );
  }

  private async renewLease(tenantId: string, conversationId: string) {
    await this.db.withTenant(tenantId, (tx) =>
      tx.update(assistantConversations).set({ leaseUntil: new Date(Date.now() + LEASE_MS) }).where(eq(assistantConversations.id, conversationId)),
    );
  }

  // ---------------------------------------------------------------- the agent loop

  /** Worker entry point: answers every unanswered customer message of one conversation. */
  async processConversation(tenantId: string, conversationId: string, attempt = 0): Promise<void> {
    await runForTenant(tenantId, async () => {
      const [lease] = await this.db.withTenant(tenantId, (tx) =>
        tx
          .update(assistantConversations)
          .set({ leaseUntil: new Date(Date.now() + LEASE_MS) })
          .where(and(eq(assistantConversations.id, conversationId), or(isNull(assistantConversations.leaseUntil), lt(assistantConversations.leaseUntil, new Date()))))
          .returning({ lastSeq: assistantConversations.lastSeq }),
      );
      if (!lease) {
        // Another worker is answering; it re-checks before letting go, this is the backstop.
        if (attempt < LEASE_MAX_POLLS) await this.enqueueReply(tenantId, conversationId, `wait${Date.now()}`, attempt + 1, LEASE_POLL_MS);
        return;
      }
      try {
        for (let round = 0; round < MAX_ROUNDS; round++) {
          const more = await this.answerPending(tenantId, conversationId);
          if (!more) break;
        }
      } catch (err) {
        // The message may already be marked answered, so a retry would skip it: never go silent.
        this.logger.error({ tenantId, conversationId, err: (err as Error).message }, 'Assistant turn crashed');
        await this.deliver(tenantId, conversationId, 'agent', CANNED.error);
        await this.toWaiting(tenantId, conversationId, 'assistant_error');
      } finally {
        await this.db.withTenant(tenantId, (tx) => tx.update(assistantConversations).set({ leaseUntil: null }).where(eq(assistantConversations.id, conversationId)));
      }
      // A message that arrived after the last check (or beyond MAX_ROUNDS) gets its own job.
      const [left] = await this.db.withTenant(tenantId, (tx) =>
        tx
          .select({ n: sql<number>`count(*)::int`, seq: sql<number>`coalesce(max(${assistantMessages.seq}), 0)::int` })
          .from(assistantMessages)
          .innerJoin(assistantConversations, eq(assistantConversations.id, assistantMessages.conversationId))
          .where(
            and(
              eq(assistantMessages.conversationId, conversationId),
              eq(assistantMessages.author, 'customer'),
              gt(assistantMessages.seq, assistantConversations.answeredSeq),
              eq(assistantConversations.status, 'agent'),
            ),
          ),
      );
      if (left.n > 0) await this.enqueueReply(tenantId, conversationId, `left${left.seq}-${Date.now()}`);
    });
  }

  /** Answers one batch of pending messages. Returns true if it answered something. */
  private async answerPending(tenantId: string, conversationId: string): Promise<boolean> {
    const loaded = await this.db.withTenant(tenantId, async (tx) => {
      const [conv] = await tx.select().from(assistantConversations).where(eq(assistantConversations.id, conversationId));
      if (!conv || conv.status !== 'agent') return null;
      const pending = await tx
        .select()
        .from(assistantMessages)
        .where(and(eq(assistantMessages.conversationId, conversationId), gt(assistantMessages.seq, conv.answeredSeq), inArray(assistantMessages.author, ['customer', 'staff'])))
        .orderBy(asc(assistantMessages.seq));
      if (!pending.some((m) => m.author === 'customer')) return null;
      const settings = await this.settingsRow(tx, tenantId);
      return { conv, pending, settings };
    });
    if (!loaded) return false;
    const { conv, pending, settings } = loaded;
    const consumed = pending[pending.length - 1].seq;
    const markConsumed = () =>
      this.db.withTenant(tenantId, (tx) => tx.update(assistantConversations).set({ answeredSeq: consumed }).where(eq(assistantConversations.id, conversationId)));

    const paused = await this.ai.isOff();
    if (paused || !settings.enabled || !(conv.channel === 'whatsapp' ? settings.answerWhatsapp : settings.answerApp)) {
      await markConsumed();
      await this.toWaiting(tenantId, conversationId, paused ? 'ai_paused' : 'assistant_off');
      return true;
    }
    const block = await this.db.withTenant(tenantId, (tx) => this.credits.block(tx, tenantId, settings.keyMode, settings.monthlyCapCredits));
    const capHit = conv.creditsUsed >= settings.conversationCapCredits;
    if (block || capHit) {
      await markConsumed();
      await this.deliver(tenantId, conversationId, 'agent', CANNED.handoff);
      await this.toWaiting(tenantId, conversationId, block ?? 'conversation_cap');
      return true;
    }

    const model = conv.model ?? modelFor(settings);
    const system = await this.db.withTenant(tenantId, async (tx) => {
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
      const [b] = await tx.select().from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId));
      return buildSystemPrompt({
        ispName: b?.appName || t?.name || 'your ISP',
        persona: settings.persona,
        channel: conv.channel,
        supportPhone: b?.supportPhone || null,
        instructions: settings.instructions,
      });
    });

    // The new user turn: what the customer wrote (and any staff replies since the last turn).
    const lines = pending.map((m) => (m.author === 'staff' ? `[A colleague replied to the customer: ${m.body}]` : m.body));
    const turnText = `[${fmtDateTime(new Date())}]\n${lines.join('\n')}`;
    const mustHandoff = pending.some((m) => m.author === 'customer' && MUST_HANDOFF.test(m.body));
    const history = await this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.select().from(assistantTurns).where(eq(assistantTurns.conversationId, conversationId)).orderBy(asc(assistantTurns.seq));
      await tx.update(assistantConversations).set({ answeredSeq: consumed, model }).where(eq(assistantConversations.id, conversationId));
      return rows.map((r) => ({ role: r.role, content: r.content }) as Anthropic.Beta.BetaMessageParam);
    });
    await this.appendTurn(tenantId, conversationId, history, { role: 'user', content: [...unansweredToolResults(history), { type: 'text', text: turnText }] });

    const ctx: ToolContext = { tenantId, conversationId, channel: conv.channel, waPhone: conv.waPhone, customerId: conv.customerId, handoff: null, done: [] };
    const actions: { tool: string; ok: boolean; summary: string }[] = [];
    const apiKey = settings.keyMode === 'byo' && settings.byoKeyEnc ? decryptSecret(settings.byoKeyEnc, tenantId) : undefined;
    let reply: string | null = null;
    let spent = conv.creditsUsed;
    let total: TokenUsage = ZERO_USAGE;

    for (let step = 0; step < MAX_STEPS; step++) {
      let res: Anthropic.Beta.BetaMessage;
      await this.renewLease(tenantId, conversationId);
      try {
        res = await this.provider.complete({ model, system, tools: TOOL_DEFINITIONS, messages: history, apiKey, endUserId: conversationId, provider: apiKey ? settings.byoProvider : 'anthropic' });
      } catch (err) {
        this.logger.warn({ tenantId, conversationId, err: (err as Error).message }, 'Assistant model call failed');
        const off = await this.ai.isOff();
        ctx.handoff ??= off ? 'ai_paused' : 'assistant_error';
        reply = off ? CANNED.handoff : CANNED.error;
        break;
      }
      const usage = usageOf(res);
      total = addUsage(total, usage);
      spent += await this.credits.charge(tenantId, conversationId, res.model || model, usage, settings.keyMode);
      // Refused, cut-off and empty turns stay out of the history: the API rejects an empty
      // turn or a tool call without its result, which would break the chat once handed back.
      if (REPLAYABLE.has(res.stop_reason ?? '') && res.content.length) {
        await this.appendTurn(tenantId, conversationId, history, { role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
      }

      if (res.stop_reason === 'tool_use') {
        const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        // Sequential on purpose: identity set by one call gates the next.
        for (const call of calls) {
          const out = await this.tools.run(ctx, call.name, call.input);
          actions.push({ tool: call.name, ok: !out.isError, summary: out.summary });
          results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(out.result), is_error: out.isError });
        }
        await this.appendTurn(tenantId, conversationId, history, { role: 'user', content: results });
        if (spent >= settings.conversationCapCredits) {
          ctx.handoff ??= 'conversation_cap';
          reply = CANNED.handoff;
          break;
        }
        continue;
      }
      if (res.stop_reason === 'pause_turn') continue;
      if (res.stop_reason === 'end_turn' || res.stop_reason === 'stop_sequence') {
        reply = res.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
          .trim();
        break;
      }
      // refusal, max_tokens, context window: never run that turn's tools; a person takes it.
      ctx.handoff ??= res.stop_reason === 'refusal' ? 'refusal' : 'assistant_error';
      reply = ctx.handoff === 'refusal' ? CANNED.handoff : CANNED.error;
      break;
    }
    if (reply === null) {
      ctx.handoff ??= 'loop_limit';
      reply = CANNED.handoff;
    }
    if (mustHandoff) ctx.handoff ??= 'must_handoff';
    if (!reply) {
      // The model ended its turn without a word: the customer still gets an answer.
      ctx.handoff ??= 'cannot_resolve';
      reply = CANNED.handoff;
    }
    // Buttons only on a normal reply: a handoff or an error message must not end with choices.
    await this.deliver(tenantId, conversationId, 'agent', reply, { actions, choices: !ctx.handoff && ctx.choices?.length ? ctx.choices : undefined });
    if (ctx.handoff) await this.toWaiting(tenantId, conversationId, ctx.handoff);
    this.logger.debug({ tenantId, conversationId, model, tokens: total, actions: actions.length, handoff: ctx.handoff }, 'Assistant turn');
    return true;
  }

  private async appendTurn(tenantId: string, conversationId: string, history: Anthropic.Beta.BetaMessageParam[], turn: Anthropic.Beta.BetaMessageParam) {
    history.push(turn);
    await this.db.withTenant(tenantId, (tx) =>
      tx.insert(assistantTurns).values({ tenantId, conversationId, seq: history.length, role: turn.role === 'assistant' ? 'assistant' : 'user', content: turn.content as unknown[] }),
    );
  }

  // ---------------------------------------------------------------- delivery

  /**
   * Adds a transcript line and, for agent/staff lines on WhatsApp, sends it. An agent line is
   * dropped (null) when a person took the chat over while the model was still writing.
   */
  private async deliver(
    tenantId: string,
    conversationId: string,
    author: AssistantAuthor,
    body: string,
    o: { staffId?: string; actions?: MessageRow['actions']; choices?: InteractiveChoice[] } = {},
  ): Promise<MessageRow | null> {
    const sent = await this.db.withTenant(tenantId, async (tx) => {
      const [c] = await tx
        .update(assistantConversations)
        .set({ lastSeq: sql`${assistantConversations.lastSeq} + 1`, lastMessageAt: new Date() })
        .where(and(eq(assistantConversations.id, conversationId), author === 'agent' ? eq(assistantConversations.status, 'agent') : undefined))
        .returning();
      if (!c) return null;
      const [m] = await tx
        .insert(assistantMessages)
        .values({ tenantId, conversationId, seq: c.lastSeq, author, body: o.choices?.length ? choicesAsText(body, o.choices) : body, staffId: o.staffId ?? null, actions: o.actions?.length ? o.actions : null })
        .returning();
      return { msg: m, conv: c };
    });
    if (!sent) return null;
    const { msg, conv } = sent;
    if (conv.channel === 'whatsapp' && conv.waPhone && (author === 'agent' || author === 'staff')) {
      try {
        const wamid = o.choices?.length
          ? await this.whatsapp.sendChoices(tenantId, conv.waPhone, body, o.choices)
          : await this.whatsapp.sendText(tenantId, conv.waPhone, body);
        await this.db.withTenant(tenantId, (tx) => tx.update(assistantMessages).set({ externalId: wamid, deliveryStatus: 'sent' }).where(eq(assistantMessages.id, msg.id)));
      } catch (err) {
        this.logger.warn({ tenantId, conversationId, err: (err as Error).message }, 'WhatsApp send failed');
        await this.db.withTenant(tenantId, (tx) => tx.update(assistantMessages).set({ deliveryStatus: 'failed' }).where(eq(assistantMessages.id, msg.id)));
      }
    }
    return msg;
  }

  private async event(tx: Tx, conv: Pick<ConversationRow, 'id' | 'tenantId'>, body: string) {
    const [c] = await tx
      .update(assistantConversations)
      .set({ lastSeq: sql`${assistantConversations.lastSeq} + 1` })
      .where(eq(assistantConversations.id, conv.id))
      .returning({ seq: assistantConversations.lastSeq });
    await tx.insert(assistantMessages).values({ tenantId: conv.tenantId, conversationId: conv.id, seq: c.seq, author: 'event', body });
  }

  private toWaiting(tenantId: string, conversationId: string, reason: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [conv] = await tx.select().from(assistantConversations).where(eq(assistantConversations.id, conversationId)).for('update');
      if (conv) await this.toWaitingIn(tx, conv, reason);
    });
  }

  private async toWaitingIn(tx: Tx, conv: ConversationRow, reason: string) {
    if (conv.status !== 'agent') return;
    await tx
      .update(assistantConversations)
      .set({ status: 'waiting', handoffReason: reason, handoffAt: new Date() })
      .where(eq(assistantConversations.id, conv.id));
    await this.event(tx, conv, `Waiting for a person: ${HANDOFF_LABEL[reason] ?? reason}`);
  }

  // ---------------------------------------------------------------- the inbox (§9.3 human console)

  async inbox(staff: StaffPrincipal, q: PageQuery & { view: 'open' | 'waiting' | 'mine' | 'closed'; channel?: AssistantChannel; search?: string }) {
    return this.db.tx(async (tx) => {
      const statusWhere: Record<typeof q.view, SQL | undefined> = {
        open: ne(assistantConversations.status, 'closed'),
        waiting: eq(assistantConversations.status, 'waiting'),
        mine: and(eq(assistantConversations.status, 'human'), eq(assistantConversations.assigneeId, staff.id)),
        closed: eq(assistantConversations.status, 'closed'),
      };
      const term = q.search?.trim();
      const digits = (term?.replace(/\D/g, '') ?? '').replace(/^0/, '');
      const where = and(
        statusWhere[q.view],
        q.channel ? eq(assistantConversations.channel, q.channel) : undefined,
        term
          ? or(
              sql`${customers.fullName} ilike ${`%${term.replace(/[\\%_]/g, '\\$&')}%`}`,
              sql`${customers.accountNumber} ilike ${`%${term.replace(/[\\%_]/g, '\\$&')}%`}`,
              sql`${assistantConversations.waName} ilike ${`%${term.replace(/[\\%_]/g, '\\$&')}%`}`,
              // Without this check a name search ("Mary") would match every phone number.
              digits ? sql`${assistantConversations.waPhone} like ${`%${digits}%`}` : undefined,
            )
          : undefined,
      );
      const [{ total }] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(assistantConversations)
        .leftJoin(customers, eq(customers.id, assistantConversations.customerId))
        .where(where);
      const rows = await tx
        .select({
          c: assistantConversations,
          customerName: customers.fullName,
          accountNumber: customers.accountNumber,
          assigneeName: staffUsers.fullName,
          last: sql<string | null>`(select body from assistant_messages m where m.conversation_id = ${assistantConversations.id} and m.author <> 'event' order by m.seq desc limit 1)`,
          lastAuthor: sql<string | null>`(select author from assistant_messages m where m.conversation_id = ${assistantConversations.id} and m.author <> 'event' order by m.seq desc limit 1)`,
        })
        .from(assistantConversations)
        .leftJoin(customers, eq(customers.id, assistantConversations.customerId))
        .leftJoin(staffUsers, eq(staffUsers.id, assistantConversations.assigneeId))
        .where(where)
        // Waiting first (oldest handoff first: SLA), then most recent activity.
        .orderBy(sql`case when ${assistantConversations.status} = 'waiting' then 0 else 1 end`, sql`case when ${assistantConversations.status} = 'waiting' then ${assistantConversations.handoffAt} end asc nulls last`, desc(assistantConversations.lastMessageAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      const counts = await tx
        .select({ status: assistantConversations.status, n: sql<number>`count(*)::int` })
        .from(assistantConversations)
        .where(ne(assistantConversations.status, 'closed'))
        .groupBy(assistantConversations.status);
      const byStatus: Partial<Record<ConversationStatus, number>> = Object.fromEntries(counts.map((c) => [c.status, c.n]));
      return {
        ...paged(
          rows.map((r) => ({
            ...this.conversationDto(r.c, r.customerName, r.accountNumber, r.assigneeName),
            lastMessage: r.last ? r.last.slice(0, 140) : null,
            lastAuthor: r.lastAuthor,
          })),
          total,
          q,
        ),
        counts: byStatus,
      };
    });
  }

  private conversationDto(c: ConversationRow, customerName: string | null, accountNumber: string | null, assigneeName: string | null) {
    return {
      id: c.id,
      channel: c.channel,
      status: c.status,
      outcome: c.outcome,
      customerId: c.customerId,
      customerName,
      accountNumber,
      identifiedBy: c.identifiedBy,
      waPhone: c.waPhone,
      waName: c.waName,
      assigneeId: c.assigneeId,
      assigneeName,
      handoffReason: c.handoffReason ? (HANDOFF_LABEL[c.handoffReason] ?? c.handoffReason) : null,
      handoffAt: c.handoffAt?.toISOString() ?? null,
      creditsUsed: c.creditsUsed,
      model: c.model,
      /** WhatsApp only allows free-form replies within 24 h of the customer's last message. */
      replyWindowEndsAt: c.channel === 'whatsapp' && c.lastCustomerAt ? new Date(c.lastCustomerAt.getTime() + WHATSAPP_WINDOW_MS).toISOString() : null,
      lastMessageAt: c.lastMessageAt.toISOString(),
      createdAt: c.createdAt.toISOString(),
      closedAt: c.closedAt?.toISOString() ?? null,
    };
  }

  private messageDto(m: MessageRow, staffName?: string | null) {
    return {
      id: m.id,
      seq: m.seq,
      author: m.author,
      staffName: staffName ?? null,
      body: m.body,
      actions: m.actions ?? [],
      deliveryStatus: m.deliveryStatus,
      createdAt: m.createdAt.toISOString(),
    };
  }

  async detail(id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .select({ c: assistantConversations, customerName: customers.fullName, accountNumber: customers.accountNumber, assigneeName: staffUsers.fullName })
        .from(assistantConversations)
        .leftJoin(customers, eq(customers.id, assistantConversations.customerId))
        .leftJoin(staffUsers, eq(staffUsers.id, assistantConversations.assigneeId))
        .where(eq(assistantConversations.id, id));
      if (!row) throw notFound('Conversation', 'CONVERSATION_NOT_FOUND');
      const msgs = await tx
        .select({ m: assistantMessages, staffName: staffUsers.fullName })
        .from(assistantMessages)
        .leftJoin(staffUsers, eq(staffUsers.id, assistantMessages.staffId))
        .where(eq(assistantMessages.conversationId, id))
        .orderBy(asc(assistantMessages.seq));
      return { ...this.conversationDto(row.c, row.customerName, row.accountNumber, row.assigneeName), messages: msgs.map((r) => this.messageDto(r.m, r.staffName)) };
    });
  }

  private async lockOpen(tx: Tx, id: string): Promise<ConversationRow> {
    const [c] = await tx.select().from(assistantConversations).where(eq(assistantConversations.id, id)).for('update');
    if (!c) throw notFound('Conversation', 'CONVERSATION_NOT_FOUND');
    if (c.status === 'closed') throw conflict('CONVERSATION_CLOSED', 'This conversation is closed');
    return c;
  }

  async take(staff: StaffPrincipal, id: string) {
    await this.db.tx(async (tx) => {
      const c = await this.lockOpen(tx, id);
      if (c.status === 'human' && c.assigneeId === staff.id) return;
      await tx
        .update(assistantConversations)
        .set({ status: 'human', assigneeId: staff.id, handoffAt: c.handoffAt ?? new Date(), handoffReason: c.handoffReason ?? 'staff_takeover' })
        .where(eq(assistantConversations.id, id));
      await this.event(tx, c, `${staff.name} took over`);
    });
    return this.detail(id);
  }

  async reply(staff: StaffPrincipal, id: string, body: string) {
    const text = body.trim();
    if (!text) throw badRequest('MESSAGE_EMPTY', 'Write a reply');
    const conv = await this.db.tx(async (tx) => {
      const c = await this.lockOpen(tx, id);
      if (c.channel === 'whatsapp' && (!c.lastCustomerAt || Date.now() - c.lastCustomerAt.getTime() > WHATSAPP_WINDOW_MS)) {
        throw unprocessable('WHATSAPP_WINDOW_CLOSED', 'WhatsApp only allows replies within 24 hours of the customer’s last message. Call or text them instead.');
      }
      if (c.status !== 'human' || c.assigneeId !== staff.id) {
        await tx.update(assistantConversations).set({ status: 'human', assigneeId: staff.id, handoffAt: c.handoffAt ?? new Date(), handoffReason: c.handoffReason ?? 'staff_takeover' }).where(eq(assistantConversations.id, id));
        await this.event(tx, c, `${staff.name} took over`);
      }
      return c;
    });
    await this.deliver(staff.tenantId, conv.id, 'staff', text, { staffId: staff.id });
    return this.detail(id);
  }

  /** Back to the assistant. It answers only if the customer wrote after the last reply. */
  async release(staff: StaffPrincipal, id: string) {
    const pending = await this.db.tx(async (tx) => {
      const c = await this.lockOpen(tx, id);
      await tx.update(assistantConversations).set({ status: 'agent', assigneeId: null }).where(eq(assistantConversations.id, id));
      await this.event(tx, c, `${staff.name} handed it back to the assistant`);
      const [last] = await tx
        .select({ author: assistantMessages.author, seq: assistantMessages.seq })
        .from(assistantMessages)
        .where(and(eq(assistantMessages.conversationId, id), ne(assistantMessages.author, 'event')))
        .orderBy(desc(assistantMessages.seq))
        .limit(1);
      if (last?.author !== 'customer') return null;
      // It may have been set aside when it was handed over (assistant off): answer it now.
      await tx
        .update(assistantConversations)
        .set({ answeredSeq: sql`least(${assistantConversations.answeredSeq}, ${last.seq - 1})` })
        .where(eq(assistantConversations.id, id));
      return last.seq;
    });
    if (pending) await this.enqueueReply(staff.tenantId, id, `release${pending}-${Date.now()}`);
    return this.detail(id);
  }

  async close(staff: StaffPrincipal, id: string) {
    await this.db.tx(async (tx) => {
      const c = await this.lockOpen(tx, id);
      await tx
        .update(assistantConversations)
        .set({ status: 'closed', closedAt: new Date(), outcome: c.handoffAt ? 'resolved_by_staff' : 'resolved_by_agent', leaseUntil: null })
        .where(eq(assistantConversations.id, id));
      await this.event(tx, c, `${staff.name} closed the conversation`);
    });
    return this.detail(id);
  }

  /** Open conversations for one customer (customer profile, §23). */
  forCustomer(customerId: string) {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select()
        .from(assistantConversations)
        .where(eq(assistantConversations.customerId, customerId))
        .orderBy(desc(assistantConversations.lastMessageAt))
        .limit(10);
      return rows.map((c) => this.conversationDto(c, null, null, null));
    });
  }

  // ---------------------------------------------------------------- subscriber chat (§19.4)

  async myChat(tenantId: string, customerId: string, afterSeq = 0) {
    const paused = await this.ai.isOff();
    return this.db.withTenant(tenantId, async (tx) => {
      const s = await this.settingsRow(tx, tenantId);
      const [c] = await tx
        .select()
        .from(assistantConversations)
        .where(and(eq(assistantConversations.channel, 'app'), eq(assistantConversations.customerId, customerId), ne(assistantConversations.status, 'closed')));
      const msgs = c
        ? await tx
            .select({ m: assistantMessages, staffName: staffUsers.fullName })
            .from(assistantMessages)
            .leftJoin(staffUsers, eq(staffUsers.id, assistantMessages.staffId))
            .where(and(eq(assistantMessages.conversationId, c.id), gt(assistantMessages.seq, afterSeq), ne(assistantMessages.author, 'event')))
            .orderBy(asc(assistantMessages.seq))
        : [];
      return {
        assistantOn: !paused && s.enabled && s.answerApp,
        persona: s.persona || null,
        conversation: c ? { id: c.id, status: c.status, waitingForReply: c.status === 'agent' && c.answeredSeq < c.lastSeq && (await this.lastAuthorIsCustomer(tx, c.id)) } : null,
        // Subscribers see what was said, not which tools ran.
        messages: msgs.map((r) => ({ seq: r.m.seq, author: r.m.author, staffName: r.staffName?.split(' ')[0] ?? null, body: r.m.body, createdAt: r.m.createdAt.toISOString() })),
      };
    });
  }

  private async lastAuthorIsCustomer(tx: Tx, conversationId: string) {
    const [last] = await tx
      .select({ author: assistantMessages.author })
      .from(assistantMessages)
      .where(and(eq(assistantMessages.conversationId, conversationId), ne(assistantMessages.author, 'event')))
      .orderBy(desc(assistantMessages.seq))
      .limit(1);
    return last?.author === 'customer';
  }

  // ---------------------------------------------------------------- reporting and sweeps

  /** §19.2 usage dashboard: conversations, resolution rate, cost per resolved conversation. */
  usageReport(tenantId: string, days: number) {
    return this.db.withTenant(tenantId, async (tx) => {
      const since = sql`now() - make_interval(days => ${days})`;
      const [c] = await tx.execute<{ total: number; by_agent: number; by_staff: number; handed: number; open: number }>(sql`
        select count(*)::int as total,
               count(*) filter (where outcome = 'resolved_by_agent')::int as by_agent,
               count(*) filter (where outcome = 'resolved_by_staff')::int as by_staff,
               count(*) filter (where handoff_at is not null)::int as handed,
               count(*) filter (where status <> 'closed')::int as open
        from assistant_conversations where created_at >= ${since}`).then((r) => r.rows);
      const [u] = await tx.execute<{ credits: number; calls: number; input: string; output: string; cache_read: string }>(sql`
        select coalesce(-sum(credits), 0)::int as credits, count(*)::int as calls,
               coalesce(sum(input_tokens), 0)::text as input, coalesce(sum(output_tokens), 0)::text as output,
               coalesce(sum(cache_read_tokens), 0)::text as cache_read
        from assistant_ledger where reason = 'usage' and created_at >= ${since}`).then((r) => r.rows);
      const daily = await tx.execute<{ day: string; conversations: number; handed: number }>(sql`
        select to_char(d, 'YYYY-MM-DD') as day,
               (select count(*) from assistant_conversations c where (c.created_at at time zone 'Africa/Nairobi')::date = d)::int as conversations,
               (select count(*) from assistant_conversations c where (c.created_at at time zone 'Africa/Nairobi')::date = d and c.handoff_at is not null)::int as handed
        from generate_series((now() at time zone 'Africa/Nairobi')::date - (${days} - 1), (now() at time zone 'Africa/Nairobi')::date, interval '1 day') d
        order by d`);
      const closed = c.by_agent + c.by_staff;
      const inputAll = Number(u.input) + Number(u.cache_read);
      return {
        days,
        conversations: c.total,
        open: c.open,
        handedOff: c.handed,
        resolvedByAssistant: c.by_agent,
        resolvedByStaff: c.by_staff,
        resolutionRate: closed ? c.by_agent / closed : null,
        creditsSpent: u.credits,
        modelCalls: u.calls,
        costPerResolvedCredits: c.by_agent ? Math.round(u.credits / c.by_agent) : null,
        cacheHitRate: inputAll ? Number(u.cache_read) / inputAll : null,
        daily: daily.rows,
      };
    });
  }

  /** Backstop for a worker that died mid-reply: the customer's message goes to a person. */
  async rescueStuck(): Promise<number> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ id: assistantConversations.id, tenantId: assistantConversations.tenantId })
        .from(assistantConversations)
        .where(
          and(
            eq(assistantConversations.status, 'agent'),
            lt(assistantConversations.lastCustomerAt, new Date(Date.now() - STUCK_AFTER_MS)),
            or(isNull(assistantConversations.leaseUntil), lt(assistantConversations.leaseUntil, new Date())),
            sql`(select m.author from assistant_messages m where m.conversation_id = ${assistantConversations.id} and m.author <> 'event' order by m.seq desc limit 1) = 'customer'`,
          ),
        )
        .limit(200),
    );
    for (const r of rows) await this.toWaiting(r.tenantId, r.id, 'assistant_error');
    if (rows.length) this.logger.warn({ conversations: rows.length }, 'Unanswered chats handed to people');
    return rows.length;
  }

  /** Idle assistant chats close themselves after a day; staff-held ones never do. */
  async closeIdle(): Promise<number> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .update(assistantConversations)
        .set({
          status: 'closed',
          closedAt: new Date(),
          outcome: sql`case when exists (select 1 from assistant_messages m where m.conversation_id = ${assistantConversations.id} and m.author = 'agent') then 'resolved_by_agent' else 'abandoned' end`,
          leaseUntil: null,
        })
        .where(and(eq(assistantConversations.status, 'agent'), sql`${assistantConversations.lastMessageAt} < now() - ${IDLE_CLOSE}`))
        .returning({ id: assistantConversations.id }),
    );
    return rows.length;
  }

  /** §9.3 privacy: transcripts deleted after each ISP's retention (default 90 days). */
  async purgeExpired(): Promise<number> {
    const res = await this.db.asSystem((tx) =>
      tx.execute<{ n: number }>(sql`
        with gone as (
          delete from assistant_conversations c
          where c.status = 'closed'
            and c.closed_at < now() - make_interval(days => coalesce((select s.retention_days from assistant_settings s where s.tenant_id = c.tenant_id), 90))
            and ${notHeld(sql.raw('c.tenant_id'), sql.raw('c.customer_id'))}
          returning 1
        ) select count(*)::int as n from gone`),
    );
    return res.rows[0]?.n ?? 0;
  }
}
