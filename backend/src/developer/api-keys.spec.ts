jest.mock('../config/env', () => ({ env: { TOKEN_HASH_SECRET: 'test-secret-test-secret-test-secret', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') } }));
import { createHmac } from 'node:crypto';
import { keyMatches, MAX_ATTEMPTS, newApiKey, prefixOf, signWebhook } from './api-keys';

describe('API keys', () => {
  it('makes keys that parse back to their stored prefix and hash', () => {
    const k = newApiKey();
    expect(k.key).toMatch(/^np_live_[A-Za-z0-9]{42}$/);
    expect(prefixOf(k.key)).toBe(k.prefix);
    expect(keyMatches(k.key, k.hash)).toBe(true);
  });
  it('rejects malformed and wrong keys', () => {
    const k = newApiKey();
    expect(prefixOf('np_live_short')).toBeNull();
    expect(prefixOf(`Bearer ${k.key}`)).toBeNull();
    expect(keyMatches(k.key.slice(0, -1) + (k.key.endsWith('a') ? 'b' : 'a'), k.hash)).toBe(false);
  });
});

describe('webhook signatures', () => {
  it('signs "<t>.<body>" with HMAC-SHA256', () => {
    const body = '{"type":"payment.received"}';
    const h = signWebhook('whsec_x', body, 1700000000);
    const expected = createHmac('sha256', 'whsec_x').update(`1700000000.${body}`).digest('hex');
    expect(h).toBe(`t=1700000000,v1=${expected}`);
  });
  it('retries for a bounded number of attempts', () => expect(MAX_ATTEMPTS).toBe(9));
});
