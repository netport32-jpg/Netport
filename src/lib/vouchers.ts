/**
 * Voucher pricing engine. Pure functions — same code can run on
 * NestJS server and in the browser preview.
 */

import type { Plan } from "./types";
import type { Voucher, VoucherQuote } from "./advanced-types";

export function quoteVoucher(plan: Plan, voucher: Voucher | null): VoucherQuote {
  const original = plan.price;
  if (!voucher) return { original, discount: 0, final: original, voucherId: null };

  let discount = 0;
  if (voucher.type === "full") discount = original;
  else if (voucher.type === "percent") discount = Math.round((original * voucher.value) / 100);
  else if (voucher.type === "fixed") discount = Math.min(voucher.value, original);

  const final = Math.max(0, original - discount);
  return { original, discount, final, voucherId: voucher.id };
}

export type VoucherEligibilityError =
  | "inactive"
  | "expired"
  | "not_started"
  | "plan_not_eligible"
  | "user_not_eligible"
  | "fully_redeemed"
  | "user_limit_reached";

export interface EligibilityContext {
  customerId: string;
  planId: string;
  customerStatus: "active" | "suspended" | "pending" | "expired";
  /** Number of times THIS customer has already used the voucher. */
  customerRedemptionCount: number;
  /** Total redemptions across all customers. */
  totalRedemptionCount: number;
  now?: Date;
}

export function checkEligibility(v: Voucher, ctx: EligibilityContext): VoucherEligibilityError | null {
  const now = ctx.now ?? new Date();
  if (!v.isActive) return "inactive";
  if (new Date(v.validFrom) > now) return "not_started";
  if (new Date(v.validUntil) < now) return "expired";

  if (v.eligiblePlanIds.length > 0 && !v.eligiblePlanIds.includes(ctx.planId)) {
    return "plan_not_eligible";
  }

  if (v.assignmentScope === "users" && !(v.assignedUserIds ?? []).includes(ctx.customerId)) {
    return "user_not_eligible";
  }
  if (v.assignmentScope === "segment") {
    const seg = v.segment ?? "all";
    if (seg === "active" && ctx.customerStatus !== "active") return "user_not_eligible";
    if (seg === "suspended" && ctx.customerStatus !== "suspended") return "user_not_eligible";
    // "expiring" eligibility is computed server-side from subscription data; trust caller in mock.
  }

  if (v.maxRedemptions !== null && ctx.totalRedemptionCount >= v.maxRedemptions) {
    return "fully_redeemed";
  }
  if (ctx.customerRedemptionCount >= v.maxPerUser) return "user_limit_reached";

  return null;
}

export const ELIGIBILITY_MESSAGES: Record<VoucherEligibilityError, string> = {
  inactive: "This voucher has been disabled.",
  expired: "This voucher has expired.",
  not_started: "This voucher isn't active yet.",
  plan_not_eligible: "This voucher doesn't apply to the selected plan.",
  user_not_eligible: "You're not eligible for this voucher.",
  fully_redeemed: "This voucher has been fully redeemed.",
  user_limit_reached: "You've already used this voucher.",
};

export function describeVoucher(v: Voucher): string {
  if (v.type === "full") return "Free — full plan covered";
  if (v.type === "percent") return `${v.value}% off`;
  return `KES ${v.value.toLocaleString()} off`;
}
