/** Fraud / eligibility rules for the referral programme (Africa/Nairobi calendar). */

/** Longest wait an ISP can set before a new customer may invite friends. */
export const REFERRER_MAX_WAIT_DAYS = 365;
const DAY_MS = 86_400_000;

export type ReferrerEligibility = { ok: true } | { ok: false; code: 'REFERRER_TOO_NEW' | 'REFERRER_INACTIVE'; message: string };

/**
 * Referrer must be active and, when the ISP set a wait (`minDays`, 0 = none), have been a customer
 * that long. Rewards are paid only after the friend pays, so the wait is the ISP's choice.
 */
export function checkReferrerEligibility(
  customer: { createdAt: Date; status: string },
  minDays = 0,
  now = new Date(),
): ReferrerEligibility {
  const ageMs = now.getTime() - customer.createdAt.getTime();
  if (minDays > 0 && ageMs < minDays * DAY_MS) {
    const left = Math.max(1, Math.ceil((minDays * DAY_MS - ageMs) / DAY_MS));
    return {
      ok: false,
      code: 'REFERRER_TOO_NEW',
      message: `You can invite friends after ${minDays} day${minDays === 1 ? '' : 's'} as a customer (${left} more day${left === 1 ? '' : 's'}).`,
    };
  }
  if (customer.status !== 'active') {
    return {
      ok: false,
      code: 'REFERRER_INACTIVE',
      message: 'Only active customers can share referral links.',
    };
  }
  return { ok: true };
}

export type InviteeFraud =
  | { ok: true }
  | { ok: false; code: 'INVITEE_ALREADY_CUSTOMER' | 'SELF_REFERRAL'; message: string };

/**
 * Invitee phone/email must not already belong to a customer on this ISP.
 * Also blocks referring yourself (same phone as the referrer).
 */
export function checkInviteeFraud(input: {
  inviteePhone?: string | null;
  inviteeEmail?: string | null;
  existingCustomer: boolean;
  referrerPhone?: string | null;
}): InviteeFraud {
  const phone = input.inviteePhone?.trim() || null;
  if (phone && input.referrerPhone && phone === input.referrerPhone) {
    return { ok: false, code: 'SELF_REFERRAL', message: 'You cannot use your own referral link.' };
  }
  if (input.existingCustomer) {
    return {
      ok: false,
      code: 'INVITEE_ALREADY_CUSTOMER',
      message: 'This phone or email already belongs to a customer. Referrals are for new customers only.',
    };
  }
  return { ok: true };
}

/** Calendar-month cap: rewards already issued this month vs programme max. */
export function underMonthlyCap(rewardsThisMonth: number, maxPerMonth: number): boolean {
  return rewardsThisMonth < maxPerMonth;
}
