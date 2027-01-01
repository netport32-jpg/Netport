import { centsToSms, drift, kesText, mirror, priceCents, smsToCents, stageOf, urgentBelow } from './wallet-rules';

const row = (cents: number, segments: number, converted: number, price = 0.6) => ({ balanceCents: cents, balanceSegments: segments, convertedSegments: converted, priceKesPerSegment: price });

describe('message balance in money', () => {
  it('turns SMS into exact cents, part of a cent in the ISP\'s favour', () => {
    expect(smsToCents(1998, 0.6)).toBe(119_880);
    expect(smsToCents(3, 0.605)).toBe(182); // 181.5
    expect(smsToCents(-3, 0.605)).toBe(-181);
    expect(smsToCents(1, 0.29)).toBe(29);
    expect(smsToCents(0, 0.6)).toBe(0);
  });

  it('prices one SMS in whole cents without floating point surprises', () => {
    expect([0.6, 0.29, 0.57, 1.1, 0.605, 0].map(priceCents)).toEqual([60, 29, 57, 110, 60, 0]);
    expect(centsToSms(119_880, 60)).toBe(1998);
    expect(centsToSms(-500, 60)).toBe(0);
    expect(centsToSms(500, 0)).toBe(0);
  });

  it('counts what the old version did exactly once', () => {
    expect(drift(row(60_000, 1000, 1000))).toEqual({ sms: 0, cents: 0 });
    expect(drift(row(60_000, 990, 1000))).toEqual({ sms: -10, cents: -600 });
    expect(drift(row(0, 50, 0))).toEqual({ sms: 50, cents: 3_000 });
    const after = mirror(59_400, row(60_000, 990, 1000));
    expect(after).toEqual({ balanceSegments: 990, convertedSegments: 990 });
    expect(drift({ ...row(59_400, 0, 0), ...after }).sms).toBe(0);
    expect(mirror(-1_500, row(-1_500, 0, 0))).toEqual({ balanceSegments: 0, convertedSegments: 0 });
  });

  it('writes money with two decimals', () => {
    expect(kesText(119_880)).toBe('KES 1,198.80');
    expect(kesText(-1_500)).toBe('-KES 15.00');
  });
});

describe('how near the end a balance is', () => {
  const at = (cents: number, over: Partial<Parameters<typeof stageOf>[1]> = {}) => stageOf(cents, { lowThresholdCents: 6_000, urgentThresholdCents: 3_000, priceKesPerSegment: 0.6, ...over });

  it('goes from fine to low, urgent and used up', () => {
    expect([6_001, 6_000, 3_001, 3_000, 60, 59, 0, -500].map((c) => at(c))).toEqual([0, 1, 1, 2, 2, 3, 3, 3]);
    expect(at(100, { urgentThresholdCents: null })).toBe(1);
    expect(at(0, { priceKesPerSegment: 0 })).toBe(0);
  });

  it('keeps the urgent level below the first', () => {
    expect([urgentBelow(6_000, 3_000), urgentBelow(2_000, 3_000), urgentBelow(2_000, null)]).toEqual([3_000, 1_000, null]);
  });
});
