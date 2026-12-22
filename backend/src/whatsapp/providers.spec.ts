import { createHmac } from 'node:crypto';
import { verifyTwilioSignature } from './providers';

describe('verifyTwilioSignature', () => {
  const url = 'https://api.example.com/webhooks/whatsapp/twilio/abc';
  const params = { MessageSid: 'SM1', Body: 'Hello', From: 'whatsapp:+254712345678' };
  const sign = (token: string) =>
    createHmac('sha1', token)
      .update(url + 'Body' + 'Hello' + 'From' + 'whatsapp:+254712345678' + 'MessageSid' + 'SM1')
      .digest('base64');

  it('accepts Twilio\'s signature (URL, then fields sorted by name)', () => {
    expect(verifyTwilioSignature(url, params, 'secret-token', sign('secret-token'))).toBe(true);
  });
  it('rejects a wrong token, a changed field or no header', () => {
    expect(verifyTwilioSignature(url, params, 'secret-token', sign('other'))).toBe(false);
    expect(verifyTwilioSignature(url, { ...params, Body: 'Hacked' }, 'secret-token', sign('secret-token'))).toBe(false);
    expect(verifyTwilioSignature(url, params, 'secret-token', undefined)).toBe(false);
  });
});
