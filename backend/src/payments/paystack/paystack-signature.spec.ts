import { createHmac } from 'node:crypto';
import { verifyPaystackSignature } from './paystack-signature';

const body = Buffer.from('{"event":"charge.success","data":{"reference":"np_1"}}');
const whsec = 'whsec_test_0123456789';
const sk = 'sk_test_abcdef';
const now = 1_760_270_400;
const sign = (t: number, secret = whsec, raw = body) => createHmac('sha512', secret).update(`${t}.`).update(raw).digest('hex');

describe('verifyPaystackSignature', () => {
  it('accepts a fresh timestamped signature, including rotated keys (several v1 values)', () => {
    expect(verifyPaystackSignature({ rawBody: body, webhookSecret: whsec, signatureHeader: `t=${now},v1=whk_1:${sign(now)}`, nowSeconds: now }).ok).toBe(true);
    const header = `t=${now},v1=whk_old:${'ab'.repeat(64)},v1=whk_new:${sign(now)}`;
    expect(verifyPaystackSignature({ rawBody: body, webhookSecret: whsec, signatureHeader: header, nowSeconds: now }).ok).toBe(true);
  });

  it('rejects tampered bodies, wrong secrets, replays and malformed headers', () => {
    const tampered = Buffer.from(body.toString().replace('np_1', 'np_2'));
    expect(verifyPaystackSignature({ rawBody: tampered, webhookSecret: whsec, signatureHeader: `t=${now},v1=k:${sign(now)}`, nowSeconds: now })).toEqual({ ok: false, reason: 'signature mismatch' });
    expect(verifyPaystackSignature({ rawBody: body, webhookSecret: whsec, signatureHeader: `t=${now},v1=k:${sign(now, 'whsec_other')}`, nowSeconds: now }).ok).toBe(false);
    expect(verifyPaystackSignature({ rawBody: body, webhookSecret: whsec, signatureHeader: `t=${now - 301},v1=k:${sign(now - 301)}`, nowSeconds: now })).toEqual({ ok: false, reason: 'stale signature' });
    expect(verifyPaystackSignature({ rawBody: body, webhookSecret: whsec, signatureHeader: 'garbage', nowSeconds: now }).ok).toBe(false);
    expect(verifyPaystackSignature({ rawBody: body, webhookSecret: whsec, nowSeconds: now }).ok).toBe(false);
  });

  it('with a webhook secret configured, the legacy header alone is not enough (no downgrade)', () => {
    const legacy = createHmac('sha512', sk).update(body).digest('hex');
    expect(verifyPaystackSignature({ rawBody: body, webhookSecret: whsec, secretKey: sk, legacyHeader: legacy, nowSeconds: now }).ok).toBe(false);
  });

  it('legacy signature works when no webhook secret is set', () => {
    const legacy = createHmac('sha512', sk).update(body).digest('hex');
    expect(verifyPaystackSignature({ rawBody: body, secretKey: sk, legacyHeader: legacy }).ok).toBe(true);
    const flipped = legacy.slice(0, -1) + (legacy.endsWith('0') ? '1' : '0');
    expect(verifyPaystackSignature({ rawBody: body, secretKey: sk, legacyHeader: flipped }).ok).toBe(false);
    expect(verifyPaystackSignature({ rawBody: body }).ok).toBe(false);
  });
});
