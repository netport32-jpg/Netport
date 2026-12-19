import { matchesOfferAudience, mergeOfferWithVoucher, quoteOffer, isValidOfferRules } from './offer-rules';

describe('offer rules', () => {
  const now = new Date('2026-11-20T12:00:00Z');

  it('validates offer rules shape', () => {
    expect(isValidOfferRules({ audience: 'active', offerType: 'extra_days', offerValue: 5 })).toBe(true);
    expect(isValidOfferRules({ audience: 'expiring_in_days', audienceDays: 3, offerType: 'amount_off_fixed', offerValue: 400 })).toBe(true);
    expect(isValidOfferRules({ audience: 'active', offerType: 'percent_off', offerValue: 150 })).toBe(false);
    expect(isValidOfferRules(null)).toBe(false);
  });

  it('matches audience', () => {
    const live = {
      status: 'active',
      subscriptionStatus: 'active',
      expiresAt: new Date(now.getTime() + 2 * 86_400_000),
      inactiveSince: now,
      now,
    };
    expect(matchesOfferAudience({ audience: 'active', offerType: 'extra_days', offerValue: 5 }, live)).toBe(true);
    expect(matchesOfferAudience({ audience: 'expiring_in_days', audienceDays: 3, offerType: 'extra_days', offerValue: 5 }, live)).toBe(true);
    expect(matchesOfferAudience({ audience: 'expired', offerType: 'amount_off_fixed', offerValue: 400 }, live)).toBe(false);
    expect(
      matchesOfferAudience(
        { audience: 'expired', offerType: 'amount_off_fixed', offerValue: 400 },
        { ...live, status: 'expired', subscriptionStatus: 'expired', expiresAt: new Date(now.getTime() - 86_400_000) },
      ),
    ).toBe(true);
  });

  it('quotes customer service week style offers', () => {
    expect(quoteOffer(2500, { audience: 'expiring_in_days', offerType: 'extra_days', offerValue: 5 }, 'c1')).toMatchObject({
      extraDays: 5,
      discount: 0,
      label: '+5 days',
    });
    expect(quoteOffer(2500, { audience: 'expiring_in_days', offerType: 'amount_off_fixed', offerValue: 400 }, 'c1')).toMatchObject({
      discount: 400,
      extraDays: 0,
      label: 'KES 400 off',
    });
  });

  it('stacks vouchers carefully', () => {
    const offer = quoteOffer(2500, { audience: 'active', offerType: 'amount_off_fixed', offerValue: 400, stackWithVoucher: false }, 'c1');
    expect(mergeOfferWithVoucher(2500, 500, offer)).toEqual({ discount: 500, extraDays: 0, applyOfferMoney: false });
    const stack = quoteOffer(2500, { audience: 'active', offerType: 'amount_off_fixed', offerValue: 400, stackWithVoucher: true }, 'c1');
    expect(mergeOfferWithVoucher(2500, 500, stack)).toEqual({ discount: 900, extraDays: 0, applyOfferMoney: true });
    const days = quoteOffer(2500, { audience: 'active', offerType: 'extra_days', offerValue: 5 }, 'c1');
    expect(mergeOfferWithVoucher(2500, 500, days)).toEqual({ discount: 500, extraDays: 5, applyOfferMoney: true });
  });
});
