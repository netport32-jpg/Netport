import type { CampaignOfferRules, OfferAudience, OfferType } from '../database/schema';

const DAY = 86_400_000;

export interface OfferCustomerContext {
  status: string;
  subscriptionStatus: string | null;
  expiresAt: Date | null;
  /** Last activity proxy: customer updatedAt or lastLoginAt. */
  inactiveSince: Date | null;
  now?: Date;
}

export interface OfferQuote {
  campaignId: string;
  offerType: OfferType;
  offerValue: number;
  /** Money off the invoice (KES). */
  discount: number;
  /** Extra days to add on settlement. */
  extraDays: number;
  stackWithVoucher: boolean;
  requirePayBeforeDue: boolean;
  label: string;
}

export function isValidOfferRules(r: unknown): r is CampaignOfferRules {
  if (!r || typeof r !== 'object') return false;
  const o = r as Record<string, unknown>;
  const audiences: OfferAudience[] = ['active', 'expiring_in_days', 'expired', 'inactive_days'];
  const types: OfferType[] = ['extra_days', 'amount_off_fixed', 'percent_off'];
  if (!audiences.includes(o.audience as OfferAudience)) return false;
  if (!types.includes(o.offerType as OfferType)) return false;
  if (typeof o.offerValue !== 'number' || !Number.isFinite(o.offerValue) || o.offerValue < 0) return false;
  if (o.offerType === 'percent_off' && o.offerValue > 100) return false;
  if (o.audienceDays !== undefined && (typeof o.audienceDays !== 'number' || o.audienceDays < 1 || o.audienceDays > 365)) {
    return false;
  }
  return true;
}

/** Whether the customer's lifecycle matches the offer audience rule. */
export function matchesOfferAudience(rules: CampaignOfferRules, ctx: OfferCustomerContext): boolean {
  const now = ctx.now ?? new Date();
  const days = rules.audienceDays ?? (rules.audience === 'inactive_days' ? 30 : 3);
  const live = ctx.subscriptionStatus === 'active' && !!ctx.expiresAt && ctx.expiresAt > now;
  const expired =
    ctx.status === 'expired' ||
    ctx.subscriptionStatus === 'expired' ||
    (!!ctx.expiresAt && ctx.expiresAt <= now && ctx.subscriptionStatus !== 'active');

  switch (rules.audience) {
    case 'active':
      return live;
    case 'expiring_in_days':
      return live && ctx.expiresAt!.getTime() - now.getTime() <= days * DAY;
    case 'expired':
      return expired || ctx.status === 'suspended';
    case 'inactive_days': {
      const since = ctx.inactiveSince ?? ctx.expiresAt;
      if (!since) return false;
      return now.getTime() - since.getTime() >= days * DAY;
    }
    default:
      return false;
  }
}

export function quoteOffer(subtotal: number, rules: CampaignOfferRules, campaignId: string): OfferQuote {
  const stack = !!rules.stackWithVoucher;
  const requirePayBeforeDue = rules.requirePayBeforeDue !== false;
  let discount = 0;
  let extraDays = 0;
  let label = '';

  switch (rules.offerType) {
    case 'amount_off_fixed':
      discount = Math.min(subtotal, Math.max(0, Math.floor(rules.offerValue)));
      label = `KES ${discount.toLocaleString('en-KE')} off`;
      break;
    case 'percent_off':
      discount = Math.min(subtotal, Math.floor((subtotal * Math.min(100, rules.offerValue)) / 100));
      label = `${rules.offerValue}% off`;
      break;
    case 'extra_days':
      extraDays = Math.max(0, Math.floor(rules.offerValue));
      label = `+${extraDays} day${extraDays === 1 ? '' : 's'}`;
      break;
  }

  return {
    campaignId,
    offerType: rules.offerType,
    offerValue: rules.offerValue,
    discount,
    extraDays,
    stackWithVoucher: stack,
    requirePayBeforeDue,
    label,
  };
}

/**
 * Combine voucher discount + offer discount.
 * Default (no stack): keep voucher money discount, still allow extra_days from the offer.
 * Stack: sum discounts, capped at subtotal.
 */
export function mergeOfferWithVoucher(
  subtotal: number,
  voucherDiscount: number,
  offer: OfferQuote | null,
): { discount: number; extraDays: number; applyOfferMoney: boolean } {
  if (!offer) return { discount: voucherDiscount, extraDays: 0, applyOfferMoney: false };
  if (offer.offerType === 'extra_days') {
    return { discount: voucherDiscount, extraDays: offer.extraDays, applyOfferMoney: true };
  }
  if (voucherDiscount > 0 && !offer.stackWithVoucher) {
    return { discount: voucherDiscount, extraDays: 0, applyOfferMoney: false };
  }
  const discount = Math.min(subtotal, voucherDiscount + offer.discount);
  return { discount, extraDays: offer.extraDays, applyOfferMoney: true };
}
