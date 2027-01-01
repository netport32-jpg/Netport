import type { DeliveryMessageClass } from '../database/schema';

/**
 * Kinds of message whose text may be kept and sent again. Everything else is hidden, so a new kind
 * that carries a password or a private link is safe until somebody adds it here on purpose.
 */
const KEPT = new Set(['customer', 'broadcast', 'incident', 'compensation']);
const NEVER = new Set<DeliveryMessageClass>(['otp', 'password_reset']);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A link that is a key by itself: a token in the address, or a long random part. */
export function hasPrivateLink(text: string): boolean {
  for (const [url] of text.matchAll(/https?:\/\/\S+/gi)) {
    if (/[?&#][^=\s]*(token|code|key|secret|otp|pin)[^=\s]*=/i.test(url)) return true;
    const parts = url.replace(/^https?:\/\/[^/?#]+/i, '').split(/[/?&=#]/);
    if (parts.some((p) => p.replace(/[.,;:!)]+$/, '').length >= 16 && !UUID.test(p.replace(/[.,;:!)]+$/, '')) && /\d/.test(p) && /[a-z]/i.test(p))) return true;
  }
  return false;
}

/** Whether the text of this message may be stored. Codes, passwords and private links never are. */
export function keepsText(m: { messageClass: DeliveryMessageClass; relatedType?: string | null; message: string }): boolean {
  return !NEVER.has(m.messageClass) && !!m.relatedType && KEPT.has(m.relatedType) && !hasPrivateLink(m.message) && !/\b(password|PIN|verification code|one-time code)\b\s*(is\b|:)/i.test(m.message);
}
