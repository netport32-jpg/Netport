import type Anthropic from '@anthropic-ai/sdk';
import { Injectable } from '@nestjs/common';
import { AgentModelProvider, type AgentRequest } from './provider';

type Block = Anthropic.Beta.BetaContentBlock;
export type ScriptStep = (req: AgentRequest) => { content: Block[]; stop_reason: Anthropic.Beta.BetaStopReason };

let seq = 0;
export const toolUse = (name: string, input: Record<string, unknown>): Block => ({ type: 'tool_use', id: `toolu_mock_${++seq}`, name, input }) as unknown as Block;
export const text = (t: string): Block => ({ type: 'text', text: t, citations: null }) as unknown as Block;

export function mockMessage(model: string, content: Block[], stop_reason: Anthropic.Beta.BetaStopReason): Anthropic.Beta.BetaMessage {
  return {
    id: `msg_mock_${++seq}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 2400, cache_creation_input_tokens: 0 },
  } as unknown as Anthropic.Beta.BetaMessage;
}

/** What the last user turn says: tool results (by tool name) or the customer's text. */
function lastTurn(req: AgentRequest): { text: string | null; results: Record<string, Record<string, unknown>> } {
  const last = req.messages[req.messages.length - 1];
  const out: { text: string | null; results: Record<string, Record<string, unknown>> } = { text: null, results: {} };
  if (!last?.content || typeof last.content === 'string') return { text: (last?.content as string | undefined) ?? null, results: {} };
  const names = new Map<string, string>();
  for (const m of req.messages) {
    if (m.role === 'assistant' && Array.isArray(m.content)) for (const b of m.content) if (b.type === 'tool_use') names.set(b.id, b.name);
  }
  for (const b of last.content) {
    if (b.type === 'text') out.text = b.text;
    if (b.type === 'tool_result') {
      const body = typeof b.content === 'string' ? b.content : '';
      try {
        out.results[names.get(b.tool_use_id) ?? 'unknown'] = JSON.parse(body) as Record<string, unknown>;
      } catch {
        out.results[names.get(b.tool_use_id) ?? 'unknown'] = { raw: body };
      }
    }
  }
  return out;
}

function identified(req: AgentRequest): boolean {
  return JSON.stringify(req.messages).includes('\\"identified\\":true');
}

/**
 * Offline stand-in for development and tests (ASSISTANT_DRIVER=mock, refused in production).
 * Tests push exact scripted turns; otherwise a few keyword rules drive the real tools so the
 * whole loop (identity, tools, handoff, metering) runs end to end without a model.
 */
@Injectable()
export class MockAgentProvider extends AgentModelProvider {
  readonly requests: AgentRequest[] = [];
  private readonly script: ScriptStep[] = [];

  push(...steps: ScriptStep[]) {
    this.script.push(...steps);
  }

  reset() {
    this.script.length = 0;
    this.requests.length = 0;
  }

  complete(req: AgentRequest): Promise<Anthropic.Beta.BetaMessage> {
    // Snapshot: the loop keeps appending to the same history array.
    this.requests.push({ ...req, messages: structuredClone(req.messages) });
    const scripted = this.script.shift();
    if (scripted) {
      const r = scripted(req);
      return Promise.resolve(mockMessage(req.model, r.content, r.stop_reason));
    }
    return Promise.resolve(this.rules(req));
  }

  private rules(req: AgentRequest): Anthropic.Beta.BetaMessage {
    const { text: said, results } = lastTurn(req);
    const str = (v: unknown, fallback: string) => (typeof v === 'string' || typeof v === 'number' ? String(v) : fallback);
    const reply = (t: string) => mockMessage(req.model, [text(t)], 'end_turn');
    const call = (name: string, input: Record<string, unknown> = {}) => mockMessage(req.model, [toolUse(name, input)], 'tool_use');
    if (Object.keys(results).length) {
      const [name, r] = Object.entries(results)[0];
      if (name === 'identify_customer' && r.identified !== true) return reply(str(r.message ?? r.next, 'Please share your account number.'));
      if (name === 'identify_customer') return call(/pay|renew|lipa/i.test(JSON.stringify(req.messages)) ? 'send_payment_prompt' : 'run_diagnostics', /pay|renew|lipa/i.test(JSON.stringify(req.messages)) ? { amount: null } : {});
      if (name === 'run_diagnostics') return reply(`Here is what I see: ${str(r.verdict, '').replace(/_/g, ' ')}. ${str(r.advice, '')}`);
      if (name === 'send_payment_prompt') return reply(r.sent ? `I've sent an M-Pesa prompt for KES ${str(r.amount_kes, '')}. Enter your PIN to pay.` : str(r.message, 'I could not send a prompt.'));
      if (name === 'handoff_to_human') return reply("I've passed this to a colleague, who will reply here.");
      return reply(str(r.message, 'Done.'));
    }
    const t = said ?? '';
    if (/human|person|agent|refund|mtu/i.test(t)) return call('handoff_to_human', { reason: /refund/i.test(t) ? 'refund_or_compensation' : 'customer_request', note: t.slice(0, 200) });
    const acct = /\b([A-Z]{0,4}\d{4,})\b/i.exec(t.replace(/^\[[^\]]*\]\s*/, ''));
    const code = /\b(\d{6})\b/.exec(t.replace(/^\[[^\]]*\]\s*/, ''));
    if (!identified(req)) return call('identify_customer', { account_number: acct?.[1] ?? null, code: acct && code && code[1] !== acct[1] ? code[1] : null });
    if (/pay|renew|lipa/i.test(t)) return call('send_payment_prompt', { amount: null });
    return call('run_diagnostics');
  }
}
