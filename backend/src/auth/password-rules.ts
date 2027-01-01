import { createHash } from 'node:crypto';
import { env } from '../config/env';
import { badRequest } from '../common/errors';
import { COMMON_PASSWORD_WORDS } from './common-passwords';

/** Customers mostly sign in with codes; a harder rule would mostly mean more calls to their ISP. */
export const CUSTOMER_MIN = 10;
export const STAFF_MIN = 15;
/** With a second step, a shorter password is enough. */
export const STAFF_MIN_TWO_STEP = 12;

const SERVICE = 'https://api.pwnedpasswords.com/range/';
const WAIT_MS = 2_500;

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/0/g, 'o')
    .replace(/[1!]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/[$5]/g, 's')
    .replace(/7/g, 't')
    .replace(/[^a-z]/g, '');

/**
 * Built in, for when the service cannot be reached: one common word with numbers or signs around it
 * ("Password2026!"), the same few characters over and over, or a keyboard or counting run.
 */
export function isCommonPassword(password: string): boolean {
  const lower = password.toLowerCase();
  if (new Set(lower).size < 5) return true;
  const letters = lower.replace(/[^a-z]/g, '');
  const seen = [letters, plain(lower), plain(lower.replace(/^[^a-z]+|[^a-z]+$/g, ''))];
  if (seen.some((w) => COMMON_PASSWORD_WORDS.has(w))) return true;
  // The same word twice: "nairobinairobi1".
  if (seen.some((w) => w.length >= 8 && w.length % 2 === 0 && w.slice(0, w.length / 2) === w.slice(w.length / 2) && COMMON_PASSWORD_WORDS.has(w.slice(w.length / 2)))) return true;
  const runs = ['01234567890123456789', '98765432109876543210', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiopasdfghjklzxcvbnm', '1qaz2wsx3edc4rfv5tgb6yhn7ujm'];
  return runs.some((r) => r.includes(lower));
}

/** True: seen in a leak. Null: the service did not answer. Only the first 5 characters of the hash leave this server. */
async function inKnownLeak(password: string): Promise<boolean | null> {
  const hash = createHash('sha1').update(password).digest('hex').toUpperCase();
  try {
    const res = await fetch(SERVICE + hash.slice(0, 5), { headers: { 'Add-Padding': 'true', 'User-Agent': 'password-check' }, signal: AbortSignal.timeout(WAIT_MS) });
    if (!res.ok) return null;
    const rest = hash.slice(5);
    // Padding lines have a count of 0.
    return (await res.text()).split('\n').some((line) => {
      const [suffix, count] = line.trim().split(':');
      return suffix === rest && Number(count) > 0;
    });
  } catch {
    return null;
  }
}

/** Refuses a new password that is too short or already known to attackers. Passwords in use are never checked here. */
export async function assertGoodPassword(password: string, min: number): Promise<void> {
  const refuse = (code: string, message: string) => badRequest(code, message, { password: [message] });
  if (password.length < min) {
    throw refuse('PASSWORD_TOO_SHORT', `Use at least ${min} characters. Three or four plain words work well.`);
  }
  const known = isCommonPassword(password) || (env.PASSWORD_LEAK_CHECK && (await inKnownLeak(password)) === true);
  if (known) throw refuse('PASSWORD_LEAKED', 'This password is too common or was in a data leak somewhere else, so it is easy to guess. Choose a different one.');
}
