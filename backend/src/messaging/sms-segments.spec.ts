import { countSmsSegments, estimateSmsSegments, maskDestination } from './sms-segments';

describe('sms-segments', () => {
  it('counts a short GSM-7 message as 1 segment', () => {
    expect(countSmsSegments('Hello NetPort')).toBe(1);
    expect(estimateSmsSegments('Hello NetPort').encoding).toBe('gsm7');
  });

  it('splits long GSM-7 into concatenated segments', () => {
    const text = 'A'.repeat(161);
    expect(countSmsSegments(text)).toBe(2);
  });

  it('uses UCS-2 for emoji / non-GSM', () => {
    const e = estimateSmsSegments('Hi 🙂');
    expect(e.encoding).toBe('ucs2');
    expect(e.segments).toBeGreaterThanOrEqual(1);
  });

  it('masks phone and email destinations', () => {
    expect(maskDestination('254712345678')).toMatch(/^25471\*\*\*\d{3}$/);
    expect(maskDestination('owner@example.com', 'email')).toContain('@example.com');
  });
});
