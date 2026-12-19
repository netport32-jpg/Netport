import type { vouchers } from '../database/schema';

export type VoucherRow = typeof vouchers.$inferSelect;

export interface VoucherQuote {
  original: number;
  discount: number;
  final: number;
  voucherId: string | null;
}

export function quoteVoucher(price: number, voucher: VoucherRow | null): VoucherQuote {
  if (!voucher) return { original: price, discount: 0, final: price, voucherId: null };
  let discount = 0;
  if (voucher.type === 'full') discount = price;
  else if (voucher.type === 'percent') discount = Math.round((price * Math.min(100, voucher.value)) / 100);
  else discount = Math.min(voucher.value, price);
  return { original: price, discount, final: Math.max(0, price - discount), voucherId: voucher.id };
}

export type VoucherEligibilityError =
  | 'inactive'
  | 'expired'
  | 'not_started'
  | 'plan_not_eligible'
  | 'user_not_eligible'
  | 'fully_redeemed'
  | 'user_limit_reached';

export interface EligibilityContext {
  customerId: string;
  planId: string;
  customerStatus: 'active' | 'suspended' | 'pending' | 'expired';
  /** Subscription expires within 7 days (for the "expiring" segment). */
  isExpiring: boolean;
  customerRedemptionCount: number;
  totalRedemptionCount: number;
  now?: Date;
}

export function checkEligibility(v: VoucherRow, ctx: EligibilityContext): VoucherEligibilityError | null {
  const now = ctx.now ?? new Date();
  if (!v.isActive || v.deletedAt) return 'inactive';
  if (v.validFrom > now) return 'not_started';
  if (v.validUntil < now) return 'expired';
  if (v.eligiblePlanIds.length > 0 && !v.eligiblePlanIds.includes(ctx.planId)) return 'plan_not_eligible';
  if (v.assignmentScope === 'users' && !v.assignedCustomerIds.includes(ctx.customerId)) return 'user_not_eligible';
  if (v.assignmentScope === 'segment') {
    const seg = v.segment ?? 'all';
    if (seg === 'active' && ctx.customerStatus !== 'active') return 'user_not_eligible';
    if (seg === 'suspended' && ctx.customerStatus !== 'suspended' && ctx.customerStatus !== 'expired') return 'user_not_eligible';
    if (seg === 'expiring' && !ctx.isExpiring) return 'user_not_eligible';
  }
  if (v.maxRedemptions !== null && ctx.totalRedemptionCount >= v.maxRedemptions) return 'fully_redeemed';
  if (ctx.customerRedemptionCount >= v.maxPerUser) return 'user_limit_reached';
  return null;
}

export const ELIGIBILITY_MESSAGES: Record<VoucherEligibilityError, string> = {
  inactive: 'This voucher has been disabled.',
  expired: 'This voucher has expired.',
  not_started: "This voucher isn't active yet.",
  plan_not_eligible: "This voucher doesn't apply to the selected plan.",
  user_not_eligible: "You're not eligible for this voucher.",
  fully_redeemed: 'This voucher has been fully redeemed.',
  user_limit_reached: "You've already used this voucher.",
};
