import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';

const KEY = Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64');
const PREVIOUS_KEY = env.DATA_ENCRYPTION_KEY_PREVIOUS ? Buffer.from(env.DATA_ENCRYPTION_KEY_PREVIOUS, 'base64') : null;

/**
 * Global AAD when a tenant id is unavailable at the encrypt site.
 * Prefer passing the real tenant UUID so ciphertext cannot be swapped across tenants.
 */
export const GLOBAL_ENCRYPTION_AAD = 'netport:global';

function aadBuffer(tenantId?: string | null): Buffer {
  return Buffer.from(tenantId?.trim() || GLOBAL_ENCRYPTION_AAD, 'utf8');
}

/** AES-256-GCM. Format: `v1.<iv>.<tag>.<ciphertext>` (base64url parts). AAD binds ciphertext to a tenant (or {@link GLOBAL_ENCRYPTION_AAD}). */
export function encryptSecret(plain: string, tenantId?: string | null): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  cipher.setAAD(aadBuffer(tenantId));
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
}

function decryptWith(key: Buffer, iv: Buffer, tag: Buffer, ct: Buffer, aad: Buffer | null): string {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/**
 * Decrypt AES-GCM ciphertext. When `tenantId` is provided, tries tenant AAD first,
 * then global AAD, then no AAD (legacy blobs written before AAD was enabled).
 */
export function decryptSecret(payload: string, tenantId?: string | null): string {
  const [version, ivB64, tagB64, ctB64] = payload.split('.');
  if (version !== 'v1' || !ivB64 || !tagB64 || ctB64 === undefined) throw new Error('Unsupported ciphertext');
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const ct = Buffer.from(ctB64, 'base64url');

  const aadCandidates: Array<Buffer | null> = [];
  if (tenantId?.trim()) aadCandidates.push(aadBuffer(tenantId));
  aadCandidates.push(aadBuffer(null));
  aadCandidates.push(null); // pre-AAD ciphertext

  const keys = PREVIOUS_KEY ? [KEY, PREVIOUS_KEY] : [KEY];
  let lastErr: unknown;
  for (const key of keys) {
    for (const aad of aadCandidates) {
      try {
        return decryptWith(key, iv, tag, ct, aad);
      } catch (err) {
        lastErr = err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Decryption failed');
}

export function encryptOptional(plain: string | null | undefined, tenantId?: string | null): string | null {
  return plain ? encryptSecret(plain, tenantId) : null;
}

export function last4(value: string | null | undefined): string | null {
  return value ? value.slice(-4) : null;
}

/** Keyed hash for tokens/OTPs stored at rest (not reversible, not brute-forceable without the key). */
export function hashToken(token: string): string {
  return createHmac('sha256', env.TOKEN_HASH_SECRET).update(token).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * Letters and digits only. For secrets that end up on command lines and in device configs
 * (RADIUS shared secrets, router passwords): a leading '-' or shell metacharacters break tools.
 */
/** Uniform random characters from `alphabet` (crypto RNG, no modulo bias). */
export function randomChars(alphabet: string, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[randomInt(0, alphabet.length)];
  return out;
}

export function randomAlnum(length = 32): string {
  return randomChars('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', length);
}

export function randomDigits(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += randomInt(0, 10).toString();
  return out;
}
