/**
 * Provider prices (USD per million tokens) and the conversion to assistant credits.
 * Credits are KES cents: 1 credit = KES 0.01. Prices from Anthropic's published list
 * (Dec 2026); a model missing here is billed at the most expensive known rate so a
 * typo in config never makes usage free.
 */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Prompts above `tokens` (cached ones included) cost `factor` times as much. */
  longPrompt?: { tokens: number; factor: number };
}

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, longPrompt: { tokens: 100_000, factor: 5 } },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  /** Server-side refusal fallback target for Opus 5.5 ("default" routing may pick it). */
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};

const MOST_EXPENSIVE: ModelPrice = Object.values(MODEL_PRICES).reduce((a, b) => (b.output > a.output ? b : a));

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export function priceOf(model: string): ModelPrice {
  return MODEL_PRICES[model] ?? MOST_EXPENSIVE;
}

/** Provider cost in micro-USD (integer, rounded up). */
export function costMicroUsd(model: string, u: TokenUsage): number {
  const p = priceOf(model);
  // $/MTok × tokens = micro-USD exactly (1e6 cancels).
  const micro = p.input * u.inputTokens + p.output * u.outputTokens + p.cacheRead * u.cacheReadTokens + p.cacheWrite * u.cacheWriteTokens;
  const prompt = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  return Math.ceil(p.longPrompt && prompt > p.longPrompt.tokens ? micro * p.longPrompt.factor : micro);
}

/** What the ISP is charged, in credits (KES cents), never less than 1 for a billed call. */
export function creditsFor(costMicro: number, kesPerUsd: number, markup: number): number {
  if (costMicro <= 0) return 0;
  return Math.max(1, Math.ceil((costMicro / 1e6) * kesPerUsd * markup * 100));
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
