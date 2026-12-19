import { base32Decode, base32Encode, generateTotpSecret, totpCode, totpStep, totpUri, verifyTotp } from './totp';

// RFC 6238 Appendix B, SHA-1 seed "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('totp', () => {
  it('matches the RFC 6238 test vectors (last 6 digits)', () => {
    expect(totpCode(RFC_SECRET, Math.floor(59 / 30))).toBe('287082');
    expect(totpCode(RFC_SECRET, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpCode(RFC_SECRET, Math.floor(1234567890 / 30))).toBe('005924');
    expect(totpCode(RFC_SECRET, Math.floor(2000000000 / 30))).toBe('279037');
  });

  it('round-trips base32', () => {
    const buf = Buffer.from([0, 1, 2, 250, 255, 7, 9]);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });

  it('accepts one step of drift and refuses replays', () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    const s = generateTotpSecret();
    expect(verifyTotp(s, totpCode(s, step), null, now)).toBe(step);
    expect(verifyTotp(s, totpCode(s, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(s, totpCode(s, step + 1), null, now)).toBe(step + 1);
    expect(verifyTotp(s, totpCode(s, step - 2), null, now)).toBeNull();
    // Already used this step: refused.
    expect(verifyTotp(s, totpCode(s, step), step, now)).toBeNull();
    expect(verifyTotp(s, '12345', null, now)).toBeNull();
    expect(verifyTotp(s, 'abcdef', null, now)).toBeNull();
  });

  it('builds an otpauth URI', () => {
    const uri = totpUri({ issuer: 'NetPort (Sky Net)', account: 'a@b.co', secret: 'ABC' });
    expect(uri.startsWith('otpauth://totp/NetPort%20(Sky%20Net)%3Aa%40b.co?')).toBe(true);
    expect(uri).toContain('secret=ABC');
  });
});
