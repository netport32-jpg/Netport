/**
 * GSM-7 / UCS-2 SMS segment counting (ETSI TS 123 038).
 * Single: 160 GSM-7 / 70 UCS-2. Concatenated: 153 / 67 per segment.
 */

const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';

const GSM7_EXTENDED = new Set(['^', '{', '}', '\\', '[', '~', ']', '|', '€']);

function isGsm7(message: string): boolean {
  for (const ch of message) {
    if (GSM7_BASIC.includes(ch) || GSM7_EXTENDED.has(ch)) continue;
    return false;
  }
  return true;
}

/** Septet length: extended GSM chars consume two septets. */
function gsm7Length(message: string): number {
  let n = 0;
  for (const ch of message) {
    n += GSM7_EXTENDED.has(ch) ? 2 : 1;
  }
  return n;
}

export type SmsEncoding = 'gsm7' | 'ucs2';

export interface SegmentEstimate {
  encoding: SmsEncoding;
  chars: number;
  segments: number;
  charsPerSegment: number;
}

export function estimateSmsSegments(message: string): SegmentEstimate {
  const text = message ?? '';
  if (!text.length) {
    return { encoding: 'gsm7', chars: 0, segments: 0, charsPerSegment: 160 };
  }
  if (isGsm7(text)) {
    const chars = gsm7Length(text);
    if (chars <= 160) return { encoding: 'gsm7', chars, segments: 1, charsPerSegment: 160 };
    return { encoding: 'gsm7', chars, segments: Math.ceil(chars / 153), charsPerSegment: 153 };
  }
  // UCS-2 segment maths counts UTF-16 code units (emoji take 2).
  const units = text.length;
  if (units <= 70) return { encoding: 'ucs2', chars: units, segments: 1, charsPerSegment: 70 };
  return { encoding: 'ucs2', chars: units, segments: Math.ceil(units / 67), charsPerSegment: 67 };
}

export function countSmsSegments(message: string): number {
  return estimateSmsSegments(message).segments;
}

export function maskDestination(to: string, channel: 'sms' | 'email' = 'sms'): string {
  if (channel === 'email') {
    const [user, domain] = to.split('@');
    if (!domain) return '***';
    const u = user.length <= 2 ? '*'.repeat(user.length) : `${user[0]}***${user.slice(-1)}`;
    return `${u}@${domain}`;
  }
  const digits = to.replace(/\D/g, '');
  if (digits.length <= 6) return '***';
  return `${digits.slice(0, 5)}***${digits.slice(-3)}`;
}
