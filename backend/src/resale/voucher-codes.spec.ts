import { checkVoucher, codeStyleSchema, endOfDay, formatCode, generateCode, looksLikeVoucher, normalizeVoucherInput, VOUCHER_ALPHABETS } from './voucher-codes';

const DAY = 86_400_000;
const now = new Date('2026-12-16T09:00:00Z');
const plus1d = (from: Date) => new Date(from.getTime() + DAY);
const fresh = { status: 'unused' as const, firstUsedAt: null, expiresAt: null };
const firstUse = { validity: 'first_use' as const, windowStart: null, windowEnd: null, useBy: null };

describe('voucher codes', () => {
  it('generates codes only from the unambiguous alphabet, with the prefix', () => {
    for (let i = 0; i < 200; i++) {
      const c = generateCode({ charset: 'mixed', length: 8, prefix: 'KAS' });
      expect(c).toMatch(/^KAS.{8}$/);
      for (const ch of c.slice(3)) expect(VOUCHER_ALPHABETS.mixed).toContain(ch);
    }
    expect(VOUCHER_ALPHABETS.mixed).not.toMatch(/[01OIL8BS]/);
  });

  it('accepts typed input loosely and formats for print', () => {
    expect(normalizeVoucherInput(' kas-7k3 m9p ')).toBe('KAS7K3M9P');
    expect(looksLikeVoucher('KAS7K3M9P')).toBe(true);
    expect(looksLikeVoucher('AB')).toBe(false);
    expect(formatCode('KAS7K3M9PQR', 'KAS')).toBe('KAS-7K3M-9PQR');
    expect(formatCode('ABCDEFGH')).toBe('ABCD-EFGH');
  });

  it('refuses code styles that are too guessable', () => {
    expect(codeStyleSchema.safeParse({ charset: 'numeric', length: 8, prefix: '' }).success).toBe(false);
    expect(codeStyleSchema.safeParse({ charset: 'numeric', length: 10, prefix: '' }).success).toBe(true);
    expect(codeStyleSchema.safeParse({ charset: 'mixed', length: 6, prefix: '' }).success).toBe(false);
    expect(codeStyleSchema.parse({ charset: 'mixed', length: 8, prefix: 'kas-' }).prefix).toBe('KAS');
    expect(codeStyleSchema.safeParse({ charset: 'mixed', length: 8, prefix: 'TOOLONG' }).success).toBe(false);
  });

  it('first use: package validity from now; running vouchers keep their expiry', () => {
    expect(checkVoucher(fresh, firstUse, plus1d, now, 'Africa/Nairobi')).toEqual({ ok: true, expiresAt: plus1d(now), firstUse: true });
    const running = { status: 'active' as const, firstUsedAt: now, expiresAt: new Date(now.getTime() + 3600_000) };
    expect(checkVoucher(running, firstUse, plus1d, now, 'Africa/Nairobi')).toMatchObject({ ok: true, firstUse: false, expiresAt: running.expiresAt });
    expect(checkVoucher({ ...running, expiresAt: new Date(now.getTime() - 1) }, firstUse, plus1d, now, 'Africa/Nairobi')).toMatchObject({ ok: false, reason: 'expired' });
    expect(checkVoucher({ ...fresh, status: 'void' }, firstUse, plus1d, now, 'Africa/Nairobi')).toMatchObject({ ok: false, reason: 'void' });
  });

  it('fixed window: not before the start, ends with the window', () => {
    const w = { validity: 'fixed_window' as const, windowStart: new Date(now.getTime() + 3600_000), windowEnd: new Date(now.getTime() + 5 * 3600_000), useBy: null };
    expect(checkVoucher(fresh, w, plus1d, now, 'Africa/Nairobi')).toMatchObject({ ok: false, reason: 'not_yet' });
    const during = new Date(now.getTime() + 2 * 3600_000);
    expect(checkVoucher(fresh, w, plus1d, during, 'Africa/Nairobi')).toEqual({ ok: true, expiresAt: w.windowEnd, firstUse: true });
  });

  it('use-by: the whole last day counts in the ISP timezone', () => {
    // 2026-12-16 ends at 2026-12-16T21:00Z in Nairobi (UTC+3).
    expect(endOfDay('2026-12-16', 'Africa/Nairobi').toISOString()).toBe('2026-12-16T21:00:00.000Z');
    const u = { validity: 'use_by' as const, windowStart: null, windowEnd: null, useBy: '2026-12-16' };
    expect(checkVoucher(fresh, u, plus1d, new Date('2026-12-16T20:59:00Z'), 'Africa/Nairobi').ok).toBe(true);
    expect(checkVoucher(fresh, u, plus1d, new Date('2026-12-16T21:00:00Z'), 'Africa/Nairobi')).toMatchObject({ ok: false, reason: 'use_by_passed' });
  });
});
