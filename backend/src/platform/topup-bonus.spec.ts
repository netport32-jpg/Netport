import { BONUS_TABLES, bonusRate } from './platform-payments.service';

describe('top-up bonus', () => {
  it('rewards bigger SMS top-ups more than AI ones (SMS has the wider margin)', () => {
    expect(bonusRate(BONUS_TABLES.sms, 500)).toBe(0);
    expect(bonusRate(BONUS_TABLES.sms, 1_000)).toBe(0.03);
    expect(bonusRate(BONUS_TABLES.sms, 10_000)).toBe(0.1);
    expect(bonusRate(BONUS_TABLES.ai, 1_000)).toBe(0);
    expect(bonusRate(BONUS_TABLES.ai, 5_000)).toBe(0.05);
    expect(bonusRate(BONUS_TABLES.ai, 50_000)).toBe(0.08);
  });
});
