import { assertSafeUrl, isPublicAddress } from './outbound';

describe('outbound guard (SSRF, §18)', () => {
  it('tells public from private, local and reserved addresses', () => {
    for (const ip of ['8.8.8.8', '41.90.64.1', '2606:4700:4700::1111']) expect(isPublicAddress(ip)).toBe(true);
    for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', 'not-an-ip']) {
      expect(isPublicAddress(ip)).toBe(false);
    }
  });

  it('accepts only https to public hosts (private allowed in tests via OUTBOUND_ALLOW_PRIVATE)', () => {
    expect(assertSafeUrl('https://api.example.com/sms').hostname).toBe('api.example.com');
    expect(() => assertSafeUrl('https://user:pw@api.example.com')).toThrow(/credentials/);
    expect(() => assertSafeUrl('ftp://api.example.com')).toThrow(/https/);
    expect(() => assertSafeUrl('not a url')).toThrow(/valid/);
  });
});
