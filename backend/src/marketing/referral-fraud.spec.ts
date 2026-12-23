import { checkInviteeFraud, checkReferrerEligibility, underMonthlyCap } from './referral-fraud';

const REFERRER_MIN_AGE_DAYS = 30;

const DAY = 86_400_000;

describe('referral fraud rules', () => {
  const now = new Date('2026-11-23T12:00:00+03:00');

  describe('checkReferrerEligibility', () => {
    it(`rejects referrers younger than ${REFERRER_MIN_AGE_DAYS} days`, () => {
      const r = checkReferrerEligibility(
        { createdAt: new Date(now.getTime() - (REFERRER_MIN_AGE_DAYS - 1) * DAY), status: 'active' },
        REFERRER_MIN_AGE_DAYS,
        now,
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('REFERRER_TOO_NEW');
    });

    it('rejects inactive referrers even when old enough', () => {
      const r = checkReferrerEligibility(
        { createdAt: new Date(now.getTime() - 60 * DAY), status: 'suspended' },
        REFERRER_MIN_AGE_DAYS,
        now,
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('REFERRER_INACTIVE');
    });

    it('allows active referrers at or past the age threshold', () => {
      expect(
        checkReferrerEligibility({ createdAt: new Date(now.getTime() - REFERRER_MIN_AGE_DAYS * DAY), status: 'active' }, REFERRER_MIN_AGE_DAYS, now),
      ).toEqual({ ok: true });
      expect(checkReferrerEligibility({ createdAt: new Date(now.getTime() - 90 * DAY), status: 'active' }, REFERRER_MIN_AGE_DAYS, now)).toEqual({
        ok: true,
      });
    });
  });

  it('lets a brand-new active customer invite when the ISP set no wait', () => {
    expect(checkReferrerEligibility({ createdAt: now, status: 'active' }, 0, now)).toEqual({ ok: true });
    const r = checkReferrerEligibility({ createdAt: new Date(now.getTime() - 2 * DAY), status: 'active' }, 7, now);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('5 more days');
  });

  describe('checkInviteeFraud', () => {
    it('rejects when invitee phone/email already belongs to a customer', () => {
      const r = checkInviteeFraud({ inviteePhone: '254712345678', existingCustomer: true, referrerPhone: '254700000001' });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('INVITEE_ALREADY_CUSTOMER');
    });

    it('rejects self-referral by phone', () => {
      const r = checkInviteeFraud({
        inviteePhone: '254712345678',
        existingCustomer: false,
        referrerPhone: '254712345678',
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('SELF_REFERRAL');
    });

    it('allows a new invitee contact', () => {
      expect(
        checkInviteeFraud({
          inviteePhone: '254712345678',
          inviteeEmail: 'friend@example.test',
          existingCustomer: false,
          referrerPhone: '254700000001',
        }),
      ).toEqual({ ok: true });
    });
  });

  describe('underMonthlyCap', () => {
    it('enforces the monthly reward cap', () => {
      expect(underMonthlyCap(9, 10)).toBe(true);
      expect(underMonthlyCap(10, 10)).toBe(false);
      expect(underMonthlyCap(0, 1)).toBe(true);
    });
  });
});
