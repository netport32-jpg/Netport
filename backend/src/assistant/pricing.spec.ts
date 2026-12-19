import { addUsage, costMicroUsd, creditsFor, priceOf, ZERO_USAGE } from './pricing';

describe('assistant pricing', () => {
  it('prices each token class separately', () => {
    // Haiku 5.5: $0.10 in, $0.50 out, $0.01 cache read, $0.125 cache write per million.
    const micro = costMicroUsd('claude-haiku-5-5', { inputTokens: 10_000, outputTokens: 10_000, cacheReadTokens: 10_000, cacheWriteTokens: 10_000 });
    expect(micro).toBe(7_350);
  });

  it('bills Haiku prompts above 100K tokens at the long-prompt rate', () => {
    const usage = (cacheReadTokens: number) => ({ inputTokens: 0, outputTokens: 1000, cacheReadTokens, cacheWriteTokens: 0 });
    expect(costMicroUsd('claude-haiku-5-5', usage(100_000))).toBe(1_500);
    expect(costMicroUsd('claude-haiku-5-5', usage(200_000))).toBe(12_500);
  });

  it('bills an unknown model at the most expensive known rate', () => {
    const unknown = priceOf('claude-something-new');
    expect(unknown.output).toBeGreaterThanOrEqual(priceOf('claude-opus-5-5').output);
  });

  it('turns cost into KES cents with markup and never charges zero for real usage', () => {
    // $1 at 130 KES/$ and 1.25 markup = KES 162.50 = 16 250 cents.
    expect(creditsFor(1_000_000, 130, 1.25)).toBe(16_250);
    expect(creditsFor(1, 130, 1.25)).toBe(1);
    expect(creditsFor(0, 130, 1.25)).toBe(0);
  });

  it('adds usage field by field', () => {
    const u = addUsage(ZERO_USAGE, { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 });
    expect(addUsage(u, u)).toEqual({ inputTokens: 2, outputTokens: 4, cacheReadTokens: 6, cacheWriteTokens: 8 });
  });
});
