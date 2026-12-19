import { checkEligibility, quoteVoucher, type EligibilityContext, type VoucherRow } from './voucher-rules';

function voucher(partial: Partial<VoucherRow> & Pick<VoucherRow, 'type' | 'value'>): VoucherRow {
  const now = new Date('2026-11-23T12:00:00+03:00');
  return {
    id: '11111111-1111-1111-1111-111111111111',
    tenantId: '22222222-2222-2222-2222-222222222222',
    code: 'SAVE50',
    eligiblePlanIds: [],
    assignmentScope: 'public',
    assignedCustomerIds: [],
    segment: null,
    maxRedemptions: 1,
    maxPerUser: 1,
    validFrom: new Date(now.getTime() - 86_400_000),
    validUntil: new Date(now.getTime() + 86_400_000),
    isActive: true,
    createdById: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

const baseCtx: EligibilityContext = {
  customerId: '33333333-3333-3333-3333-333333333333',
  planId: '44444444-4444-4444-4444-444444444444',
  customerStatus: 'active',
  isExpiring: false,
  customerRedemptionCount: 0,
  totalRedemptionCount: 0,
  now: new Date('2026-11-23T12:00:00+03:00'),
};

describe('voucher rules', () => {
  it('quotes full / percent / fixed discounts', () => {
    expect(quoteVoucher(1500, voucher({ type: 'full', value: 0 }))).toEqual({
      original: 1500,
      discount: 1500,
      final: 0,
      voucherId: '11111111-1111-1111-1111-111111111111',
    });
    expect(quoteVoucher(1000, voucher({ type: 'percent', value: 25 }))).toMatchObject({ discount: 250, final: 750 });
    expect(quoteVoucher(1000, voucher({ type: 'fixed', value: 300 }))).toMatchObject({ discount: 300, final: 700 });
  });

  it('blocks concurrent over-redemption via fully_redeemed', () => {
    const v = voucher({ type: 'full', value: 0, maxRedemptions: 1 });
    expect(checkEligibility(v, { ...baseCtx, totalRedemptionCount: 0 })).toBeNull();
    expect(checkEligibility(v, { ...baseCtx, totalRedemptionCount: 1 })).toBe('fully_redeemed');
  });

  it('enforces per-user limits', () => {
    expect(checkEligibility(voucher({ type: 'percent', value: 10, maxPerUser: 1 }), { ...baseCtx, customerRedemptionCount: 1 })).toBe(
      'user_limit_reached',
    );
  });
});
