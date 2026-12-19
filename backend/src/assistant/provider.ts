import Anthropic from '@anthropic-ai/sdk';
import { Injectable } from '@nestjs/common';
import { env } from '../config/env';
import type { AiProvider } from '../database/schema';

/** One model turn: everything the model needs, built fresh per request (§19.3 point 2). */
export interface AgentRequest {
  model: string;
  /** Frozen per tenant: cached, so it must not carry per-request values. */
  system: string;
  tools: Anthropic.Beta.BetaTool[];
  messages: Anthropic.Beta.BetaMessageParam[];
  /** BYO key; managed AI uses the platform credentials the SDK resolves itself. */
  apiKey?: string;
  /** Opaque, non-identifying id for the provider's abuse tracking. */
  endUserId?: string;
  /** Whose API answers; Anthropic when unset. Other providers always use `apiKey`. */
  provider?: AiProvider;
}

/**
 * Provider adapter (§19.2). Anthropic ships first; another provider is another adapter
 * with its own conformance tests, not a branch inside the agent loop.
 */
export abstract class AgentModelProvider {
  abstract complete(req: AgentRequest): Promise<Anthropic.Beta.BetaMessage>;
}

/** Models that support server-side refusal fallback (`fallbacks: "default"`). Haiku has none. */
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-fable-5-2']);

/** Customer-support chat: short turns, routine tool use. Thinking still counts toward this. */
const MAX_TOKENS = 8192;

@Injectable()
export class AnthropicProvider extends AgentModelProvider {
  private managed: Anthropic | null = null;

  private client(apiKey?: string): Anthropic {
    const opts = { timeout: env.ASSISTANT_HTTP_TIMEOUT_MS, maxRetries: 2 };
    if (apiKey) return new Anthropic({ ...opts, apiKey });
    this.managed ??= new Anthropic(opts);
    return this.managed;
  }

  complete(req: AgentRequest): Promise<Anthropic.Beta.BetaMessage> {
    const fallback = FALLBACK_MODELS.has(req.model);
    const betas: Anthropic.Beta.AnthropicBeta[] = ['thinking-binding-controls-2026-08-01'];
    if (fallback) betas.push('server-side-fallback-2026-07-01');
    return this.client(req.apiKey).beta.messages.create({
      model: req.model,
      max_tokens: MAX_TOKENS,
      betas,
      ...(fallback ? { fallbacks: 'default' as const } : {}),
      // Thinking can't be turned off on these models; effort is the lever. History is
      // append-only, but if a block ever fails the prefix check we degrade, not fail.
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      output_config: { effort: 'low' },
      // Tools render before system, so one breakpoint here caches both; the top-level
      // marker caches the growing conversation.
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      tools: req.tools,
      cache_control: { type: 'ephemeral' },
      messages: req.messages,
      ...(req.endUserId ? { metadata: { user_id: req.endUserId } } : {}),
    });
  }
}
