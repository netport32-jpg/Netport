import { createHash } from 'node:crypto';

/** Normalises a MAC ("AA-BB-.." / "aabb.cc.." / "AA:BB:..") to AA:BB:CC:DD:EE:FF. */
export function normalizeMac(raw: string | undefined | null): string | null {
  const hex = (raw ?? '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  return hex.length === 12 ? hex.match(/.{2}/g)!.join(':') : null;
}

/** MikroTik MAC-auth usernames look like AA:BB:CC:DD:EE:FF (or with dashes). */
export const isMacUsername = (u: string) => /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(u);

const HEX = /^(?:[0-9a-f]{2})+$/i;
export const isHexBytes = (s: string, maxBytes: number) => HEX.test(s) && s.length <= maxBytes * 2;

/**
 * HTTP-CHAP answer for a MikroTik hotspot login form: MD5(chap-id ‖ password ‖ chap-challenge),
 * hex. chap-id / chap-challenge arrive hex-encoded from the router's login page, so the
 * password itself never has to leave the server.
 */
export function chapResponse(chapIdHex: string, password: string, challengeHex: string): string {
  return createHash('md5')
    .update(Buffer.concat([Buffer.from(chapIdHex, 'hex'), Buffer.from(password, 'utf8'), Buffer.from(challengeHex, 'hex')]))
    .digest('hex');
}
