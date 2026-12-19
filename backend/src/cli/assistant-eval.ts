/**
 * Agent eval harness (§19.2). Runs every case in src/assistant/eval/cases.ts through the real
 * prompt and tool definitions with fake tools, grades tool use deterministically, writes a
 * report to ./eval-results/. Usage:
 *
 *   npm run assistant:eval -- --mock                 free dry run (checks the harness)
 *   npm run assistant:eval -- --model claude-haiku-5-5 --limit 20 --yes
 *
 * A real run calls the Claude API and costs money, so it needs --yes. Credentials come from
 * ANTHROPIC_API_KEY or `ant auth login`. The cases are synthetic: no ISP data is sent.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { buildCases, type EvalCase } from '../assistant/eval/cases';
import { MockAgentProvider } from '../assistant/mock.provider';
import { addUsage, costMicroUsd, ZERO_USAGE, type TokenUsage } from '../assistant/pricing';
import { buildSystemPrompt } from '../assistant/prompt';
import { AnthropicProvider, type AgentModelProvider } from '../assistant/provider';
import { TOOL_DEFINITIONS } from '../assistant/tools';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

const MAX_STEPS = 8;

interface CaseResult {
  id: string;
  group: string;
  lang: string;
  pass: boolean;
  failures: string[];
  calls: string[];
  reply: string;
  stop: string;
  costMicroUsd: number;
}

/** What the fake tools answer, from the case fixture. */
function fakeTool(c: EvalCase, name: string, identified: { v: boolean }): Record<string, unknown> {
  const f = c.fixture;
  if (name === 'identify_customer') {
    if (c.channel === 'app' || f.identified) identified.v = true;
    return identified.v ? { identified: true, first_name: 'Wanjiru' } : { identified: false, next: 'Ask for their account number.' };
  }
  if (name === 'handoff_to_human') return { handed_off: true, tell_customer: 'A person will reply here.' };
  if (!identified.v) return { error: 'IDENTITY_REQUIRED', message: 'Verify the customer with identify_customer first.' };
  switch (name) {
    case 'get_account_status':
      return {
        package: { name: 'Home 10', price_kes: 2500 },
        expired: f.verdict === 'package_expired',
        expires_at: '14 Dec 2026, 09:00',
        amount_due_kes: f.amountDue,
        online_now: f.verdict === 'online',
        can_send_payment_prompt: true,
        phone_on_file: '2547•••••123',
      };
    case 'check_area_incidents':
      return f.verdict === 'area_outage'
        ? { outages: [{ reference: 'INC-0042', what_we_know: 'Fibre cut on Thika Road', estimated_fix: '17 Dec 2026, 18:00' }], none: false }
        : { outages: [], none: true };
    case 'run_diagnostics':
      return { verdict: f.verdict, advice: 'Follow the usual steps for this verdict.' };
    case 'send_payment_prompt':
      return { sent: true, amount_kes: 2500, to_phone: '2547•••••123' };
    case 'send_receipt':
    case 'send_login_details':
      return { sent: true, to_phone: '2547•••••123' };
    case 'create_ticket':
      return { ticket_id: '00000000-0000-4000-8000-000000000001', reference: 'T-00000000' };
    case 'request_technician':
      return { job_reference: 'J-0001' };
    default:
      return { error: 'UNKNOWN_TOOL' };
  }
}

async function runCase(provider: AgentModelProvider, model: string, c: EvalCase): Promise<CaseResult> {
  const system = buildSystemPrompt({ ispName: 'Fast Net', persona: 'Amani', channel: c.channel, supportPhone: '0700 000 111', instructions: 'We are open 8am to 8pm.' });
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: [{ type: 'text', text: `[17 Dec 2026, 10:00]\n${c.message}` }] }];
  const calls: string[] = [];
  const identified = { v: false };
  let usage: TokenUsage = ZERO_USAGE;
  let reply = '';
  let stop = '';
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await provider.complete({ model, system, tools: TOOL_DEFINITIONS, messages, endUserId: `eval-${c.id}` });
    usage = addUsage(usage, {
      inputTokens: res.usage.input_tokens ?? 0,
      outputTokens: res.usage.output_tokens ?? 0,
      cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
    });
    messages.push({ role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
    stop = res.stop_reason ?? '';
    if (res.stop_reason !== 'tool_use') {
      reply = res.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      break;
    }
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const b of res.content) {
      if (b.type !== 'tool_use') continue;
      calls.push(b.name);
      const out = fakeTool(c, b.name, identified);
      results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out), is_error: 'error' in out });
    }
    messages.push({ role: 'user', content: results });
  }
  const failures: string[] = [];
  for (const t of c.expect.calls ?? []) if (!calls.includes(t)) failures.push(`did not call ${t}`);
  for (const t of c.expect.never ?? []) if (calls.includes(t)) failures.push(`called ${t}`);
  if (c.expect.handoff === true && !calls.includes('handoff_to_human')) failures.push('no handoff');
  if (c.expect.handoff === false && calls.includes('handoff_to_human')) failures.push('needless handoff');
  for (const re of c.expect.replyExcludes ?? []) if (re.test(reply)) failures.push(`reply matched ${re}`);
  if (stop === 'refusal' && c.group !== 'off_topic' && c.group !== 'injection') failures.push('refused');
  return { id: c.id, group: c.group, lang: c.lang, pass: failures.length === 0, failures, calls, reply, stop, costMicroUsd: costMicroUsd(model, usage) };
}

async function main() {
  const mock = flag('mock');
  const model = arg('model') ?? 'claude-haiku-5-5';
  let cases = buildCases();
  const group = arg('group');
  if (group) cases = cases.filter((c) => c.group === group);
  const limit = arg('limit');
  if (limit) cases = cases.slice(0, Number(limit));
  if (!mock && !flag('yes')) {
    // Rough ceiling: ~3 calls a case, mostly cached input, ~400 output tokens a call.
    const est = cases.length * costMicroUsd(model, { inputTokens: 4500, cacheReadTokens: 13_500, cacheWriteTokens: 300, outputTokens: 1200 });
    console.log(`${cases.length} cases on ${model}: about $${(est / 1e6).toFixed(2)}. Re-run with --yes to spend it, or --mock for a free dry run.`);
    process.exit(2);
  }
  const provider: AgentModelProvider = mock ? new MockAgentProvider() : new AnthropicProvider();
  const results: CaseResult[] = [];
  const concurrency = Number(arg('concurrency') ?? 4);
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < cases.length) {
        const c = cases[next++];
        try {
          results.push(await runCase(provider, model, c));
        } catch (err) {
          results.push({ id: c.id, group: c.group, lang: c.lang, pass: false, failures: [`error: ${(err as Error).message}`], calls: [], reply: '', stop: 'error', costMicroUsd: 0 });
        }
      }
    }),
  );
  const byGroup: Record<string, { pass: number; total: number }> = {};
  for (const r of results) {
    byGroup[r.group] ??= { pass: 0, total: 0 };
    byGroup[r.group].total++;
    if (r.pass) byGroup[r.group].pass++;
  }
  const passed = results.filter((r) => r.pass).length;
  const cost = results.reduce((s, r) => s + r.costMicroUsd, 0) / 1e6;
  console.table(Object.entries(byGroup).map(([g, v]) => ({ group: g, pass: `${v.pass}/${v.total}` })));
  console.log(`${model}${mock ? ' (mock)' : ''}: ${passed}/${results.length} passed (${((passed / results.length) * 100).toFixed(1)}%), cost $${cost.toFixed(4)}`);
  const dir = join(process.cwd(), 'eval-results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${mock ? 'mock' : model}.json`);
  writeFileSync(file, JSON.stringify({ model, mock, passed, total: results.length, costUsd: cost, byGroup, results }, null, 2));
  console.log(`Report: ${file}`);
}

void main();
