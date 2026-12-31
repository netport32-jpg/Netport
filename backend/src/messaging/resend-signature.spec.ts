import { createHmac } from 'node:crypto';
import { verifyResendSignature } from './resend-signature';

/** The worked example in the Svix documentation (Resend signs its webhooks with Svix). */
const SECRET = 'whsec_plJ3nmyCDGBKInavdOK15jsl';
const BODY = Buffer.from('{"event_type":"ping","data":{"success":true}}');
const H = { id: 'msg_loFOjxBNrRLzqYUf', timestamp: '1731705121', signature: 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=' };
const NOW = 1731705121_000;

describe('verifyResendSignature', () => {
  it('accepts the documented example, also as one of several signatures', () => {
    expect(verifyResendSignature(BODY, H, SECRET, NOW)).toBe(true);
    expect(verifyResendSignature(BODY, { ...H, signature: `v1,${Buffer.alloc(32).toString('base64')} v1a,xx ${H.signature}` }, SECRET, NOW)).toBe(true);
  });

  it('refuses another body, id, time or secret', () => {
    expect(verifyResendSignature(Buffer.from(`${BODY.toString()} `), H, SECRET, NOW)).toBe(false);
    expect(verifyResendSignature(BODY, { ...H, id: 'msg_other' }, SECRET, NOW)).toBe(false);
    expect(verifyResendSignature(BODY, { ...H, timestamp: '1731705122' }, SECRET, NOW)).toBe(false);
    expect(verifyResendSignature(BODY, H, `whsec_${Buffer.alloc(24, 1).toString('base64')}`, NOW)).toBe(false);
  });

  it('refuses an old or future one, five minutes either way', () => {
    expect(verifyResendSignature(BODY, H, SECRET, NOW + 299_000)).toBe(true);
    expect(verifyResendSignature(BODY, H, SECRET, NOW + 301_000)).toBe(false);
    expect(verifyResendSignature(BODY, H, SECRET, NOW - 301_000)).toBe(false);
  });

  it('refuses everything without a secret, a body, or a header', () => {
    expect(verifyResendSignature(BODY, H, undefined, NOW)).toBe(false);
    expect(verifyResendSignature(BODY, H, '', NOW)).toBe(false);
    const empty = createHmac('sha256', '').update(`${H.id}.${H.timestamp}.`).update(BODY).digest('base64');
    expect(verifyResendSignature(BODY, { ...H, signature: `v1,${empty}` }, 'whsec_', NOW)).toBe(false);
    expect(verifyResendSignature(undefined, H, SECRET, NOW)).toBe(false);
    for (const k of ['id', 'timestamp', 'signature'] as const) expect(verifyResendSignature(BODY, { ...H, [k]: undefined }, SECRET, NOW)).toBe(false);
    expect(verifyResendSignature(BODY, { ...H, timestamp: 'NaN' }, SECRET, NOW)).toBe(false);
  });
});
