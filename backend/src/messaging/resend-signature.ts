import { createHmac, timingSafeEqual } from 'node:crypto';

const TOLERANCE_SECONDS = 5 * 60;

/**
 * Resend signs its webhooks the Svix way: HMAC-SHA256 over `id.timestamp.body` with the base64 part
 * of the secret. The header may hold several signatures while a secret is being replaced.
 * https://docs.svix.com/receiving/verifying-payloads/how-manual
 */
export function verifyResendSignature(
  rawBody: Buffer | undefined,
  h: { id?: string; timestamp?: string; signature?: string },
  secret: string | undefined,
  now = Date.now(),
): boolean {
  if (!secret || !rawBody?.length || !h.id || !h.signature || !/^\d{1,12}$/.test(h.timestamp ?? '')) return false;
  if (Math.abs(now / 1000 - Number(h.timestamp)) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  if (!key.length) return false;
  const expected = createHmac('sha256', key).update(`${h.id}.${h.timestamp}.`).update(rawBody).digest();
  return h.signature.split(' ').some((part) => {
    const [version, value] = part.split(',');
    const given = Buffer.from(value ?? '', 'base64');
    return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected);
  });
}
