import type Anthropic from '@anthropic-ai/sdk';
import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { env } from '../config/env';
import type { AgentRequest } from './provider';

/** OpenAI Chat Completions wire types (only what we use). */
interface ChatToolCall {
  id?: string;
  type?: 'function';
  function: { name: string; arguments: string };
}
type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface ChatResponse {
  id?: string;
  model?: string;
  choices: { finish_reason: string | null; message: { content?: string | null; tool_calls?: ChatToolCall[] | null; refusal?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}

const MAX_TOKENS = 4096;

/** Tool-call ids are stored and replayed in Anthropic's shape, which only allows [A-Za-z0-9_-]. */
export function safeToolId(id: string | undefined, i: number): string {
  const clean = (id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return clean || `call_${i}_${Date.now().toString(36)}`;
}

/** Our stored (Anthropic-shaped) conversation → Chat Completions messages. */
export function toChatMessages(system: string, messages: Anthropic.Beta.BetaMessageParam[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (typeof m.content === 'string') {
      out.push(m.role === 'assistant' ? { role: 'assistant', content: m.content } : { role: 'user', content: m.content });
      continue;
    }
    const blocks: Anthropic.Beta.BetaContentBlockParam[] = m.content ?? [];
    if (m.role === 'assistant') {
      const text = blocks
        .filter((b): b is Anthropic.Beta.BetaTextBlockParam => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      const calls = blocks
        .filter((b): b is Anthropic.Beta.BetaToolUseBlockParam => b.type === 'tool_use')
        .map((b) => ({ id: b.id, type: 'function' as const, function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      // Thinking blocks belong to the model that wrote them; other providers never see them.
      if (!text && !calls.length) continue;
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // A user turn: tool results first (they must follow the assistant's calls), then any text.
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const content = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => ('text' in c && typeof c.text === 'string' ? c.text : '')).join('\n');
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: b.is_error ? `ERROR: ${content}` : content });
      }
    }
    const text = blocks
      .filter((b): b is Anthropic.Beta.BetaTextBlockParam => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    if (text) out.push({ role: 'user', content: text });
  }
  return out;
}

export function toChatTools(tools: Anthropic.Beta.BetaTool[]) {
  return tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description ?? '', parameters: t.input_schema } }));
}

const STOP: Record<string, Anthropic.Beta.BetaStopReason> = {
  stop: 'end_turn',
  tool_calls: 'tool_use',
  function_call: 'tool_use',
  length: 'max_tokens',
  content_filter: 'refusal',
};

/** A Chat Completions reply → the message shape the agent loop already understands. */
export function fromChatResponse(res: ChatResponse, model: string): Anthropic.Beta.BetaMessage {
  const choice = res.choices?.[0];
  if (!choice) throw new Error('The model returned no answer');
  const content: Record<string, unknown>[] = [];
  const text = choice.message.content?.trim();
  if (text) content.push({ type: 'text', text, citations: null });
  const calls = choice.message.tool_calls ?? [];
  calls.forEach((c, i) => {
    let input: unknown = {};
    try {
      input = c.function.arguments ? JSON.parse(c.function.arguments) : {};
    } catch {
      // Left as-is: the tool's own validation answers INVALID_INPUT and the model retries.
      input = { _unparsed: c.function.arguments.slice(0, 500) };
    }
    content.push({ type: 'tool_use', id: safeToolId(c.id, i), name: c.function.name, input });
  });
  let stop = STOP[choice.finish_reason ?? ''] ?? 'end_turn';
  // Some providers say "stop" even when they called tools.
  if (calls.length && stop === 'end_turn') stop = 'tool_use';
  if (choice.message.refusal && !calls.length) stop = 'refusal';
  const cached = res.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    id: res.id ?? 'chat',
    type: 'message',
    role: 'assistant',
    model: res.model ?? model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: Math.max(0, (res.usage?.prompt_tokens ?? 0) - cached),
      output_tokens: res.usage?.completion_tokens ?? 0,
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: 0,
    },
  } as unknown as Anthropic.Beta.BetaMessage;
}

/**
 * OpenAI-compatible providers (OpenAI, Gemini, Grok, DeepSeek, Mistral, OpenRouter) behind the
 * same interface as Anthropic. Always the ISP's own key: NetPort never pays for these.
 */
@Injectable()
export class OpenAiCompatProvider {
  async complete(baseUrl: string, req: AgentRequest): Promise<Anthropic.Beta.BetaMessage> {
    if (!req.apiKey) throw new Error('This provider needs your own API key');
    const body = {
      model: req.model,
      max_tokens: MAX_TOKENS,
      messages: toChatMessages(req.system, req.messages),
      ...(req.tools.length ? { tools: toChatTools(req.tools), tool_choice: 'auto' } : {}),
      ...(req.endUserId ? { user: req.endUserId } : {}),
    };
    try {
      const res = await axios.post<ChatResponse>(`${baseUrl}/chat/completions`, body, {
        timeout: env.ASSISTANT_HTTP_TIMEOUT_MS,
        maxRedirects: 0,
        headers: { Authorization: `Bearer ${req.apiKey}`, 'Content-Type': 'application/json' },
      });
      return fromChatResponse(res.data, req.model);
    } catch (err) {
      throw new Error(providerError(err));
    }
  }

  /** Model names on the ISP's own account, so they pick a real one instead of typing it. */
  async listModels(baseUrl: string, apiKey: string): Promise<string[]> {
    try {
      const res = await axios.get<{ data?: { id: string }[] }>(`${baseUrl}/models`, {
        timeout: 15_000,
        maxRedirects: 0,
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      return (res.data.data ?? [])
        .map((m) => m.id.replace(/^models\//, ''))
        .filter((id) => !/embed|whisper|tts|dall-e|image|audio|moderation|realtime|transcribe|search/i.test(id))
        .sort();
    } catch (err) {
      throw new Error(providerError(err));
    }
  }
}

/** A short reason the ISP can act on; never echoes headers (the key). */
export function providerError(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    const data = err.response?.data as { error?: { message?: string } | string; message?: string } | undefined;
    const msg = typeof data?.error === 'string' ? data.error : (data?.error?.message ?? data?.message ?? err.message);
    if (status === 401 || status === 403) return 'The provider refused that key. Check it is correct and active.';
    if (status === 404) return 'The provider does not know that model. Load the list of models and pick one.';
    if (status === 429) return 'The provider says you are over your limit or out of credit.';
    return `The provider answered ${status ?? 'with an error'}: ${String(msg).slice(0, 160)}`;
  }
  return (err as Error).message.slice(0, 200);
}
