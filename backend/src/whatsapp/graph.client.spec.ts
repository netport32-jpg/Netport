import { createHmac } from 'node:crypto';
import { verifyMetaSignature } from './graph.client';

describe('verifyMetaSignature', () => {
  const secret = 'app-secret-app-secret';
  const body = Buffer.from('{"object":"whatsapp_business_account"}');
  const good = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

  it('accepts the exact signature', () => expect(verifyMetaSignature(body, good, secret)).toBe(true));
  it('accepts upper-case hex', () => expect(verifyMetaSignature(body, good.toUpperCase().replace('SHA256', 'sha256'), secret)).toBe(true));
  it('rejects a changed body', () => expect(verifyMetaSignature(Buffer.from(`${body.toString()} `), good, secret)).toBe(false));
  it('rejects another secret', () => expect(verifyMetaSignature(body, good, 'other-secret-other')).toBe(false));
  it('rejects missing parts', () => {
    expect(verifyMetaSignature(undefined, good, secret)).toBe(false);
    expect(verifyMetaSignature(body, undefined, secret)).toBe(false);
    expect(verifyMetaSignature(body, good, undefined)).toBe(false);
    expect(verifyMetaSignature(body, 'sha1=abc', secret)).toBe(false);
  });
});
