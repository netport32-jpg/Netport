import { createHmac, timingSafeEqual } from 'node:crypto';

/** Paystack rejects events older than this; so do we (replay window). */
export const PAYSTACK_SIGNATURE_TOLERANCE_S = 300;

const hexEqual = (a: string, b: string) => {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};

/**
 * Verifies a Paystack webhook. Prefers the timestamped `Paystack-Signature`
 * (`t=<unix>,v1=<keyId>:<hex>`, HMAC-SHA512 of `t + "." + rawBody` with the whsec_ secret);
 * falls back to the legacy `x-paystack-signature` (HMAC-SHA512 of rawBody with the secret key)
 * only when no webhook secret is configured. Constant-time comparisons throughout.
 */
export function verifyPaystackSignature(input: {
  rawBody: Buffer;
  signatureHeader?: string;
  legacyHeader?: string;
  webhookSecret?: string | null;
  secretKey?: string | null;
  nowSeconds?: number;
}): { ok: true } | { ok: false; reason: string } {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (input.webhookSecret) {
    if (!input.signatureHeader) return { ok: false, reason: 'missing Paystack-Signature' };
    const parts = input.signatureHeader.split(',').map((p) => p.trim());
    const t = parts.find((p) => p.startsWith('t='))?.slice(2);
    const sigs = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3).split(':').pop() ?? '');
    if (!t || !/^\d+$/.test(t) || !sigs.length) return { ok: false, reason: 'malformed Paystack-Signature' };
    if (Math.abs(now - Number(t)) > PAYSTACK_SIGNATURE_TOLERANCE_S) return { ok: false, reason: 'stale signature' };
    const expected = createHmac('sha512', input.webhookSecret).update(`${t}.`).update(input.rawBody).digest('hex');
    return sigs.some((s) => hexEqual(s, expected)) ? { ok: true } : { ok: false, reason: 'signature mismatch' };
  }
  if (input.secretKey && input.legacyHeader) {
    const expected = createHmac('sha512', input.secretKey).update(input.rawBody).digest('hex');
    return hexEqual(input.legacyHeader, expected) ? { ok: true } : { ok: false, reason: 'signature mismatch' };
  }
  return { ok: false, reason: 'no signature' };
}
