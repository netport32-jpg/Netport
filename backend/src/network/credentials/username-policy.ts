/**
 * Username & password policy (MASTER_PLAN §24). Pure: the caller supplies the sequence number and
 * a random source, so the generator is deterministic in tests.
 */
import type { CredentialPolicy } from '../../database/schema';

export const UNAMBIGUOUS = 'abcdefghjkmnpqrstuvwxyz23456789';
const TOKEN = /\{([a-z_0-9]+)(?::(\d+))?\}/g;
const KNOWN = new Set(['prefix', 'seq', 'account', 'phone', 'phone_last6', 'first_name', 'site_code', 'random']);
/** At least one of these keeps generated usernames apart. */
const DISTINCT = new Set(['seq', 'account', 'phone', 'phone_last6', 'random']);
export const USERNAME_RE = /^[A-Za-z0-9._@-]{1,64}$/;

export interface UsernameFacts {
  seq: number;
  accountNumber: string;
  /** 2547XXXXXXXX */
  phone: string;
  fullName: string;
  siteName: string | null;
}

export type RandomChars = (alphabet: string, n: number) => string;

/** Problems with a pattern, for the settings form (empty = valid). */
export function patternProblems(pattern: string): string[] {
  const problems: string[] = [];
  const tokens = [...pattern.matchAll(TOKEN)];
  const unknown = tokens.map((t) => t[1]).filter((t) => !KNOWN.has(t));
  if (unknown.length) problems.push(`Unknown token(s): ${unknown.map((t) => `{${t}}`).join(', ')}`);
  for (const t of tokens) {
    const n = t[2] ? Number(t[2]) : undefined;
    if (t[1] === 'random' && (n === undefined || n < 2 || n > 12)) problems.push('{random:n} needs n between 2 and 12');
    if (t[1] === 'seq' && n !== undefined && (n < 1 || n > 8)) problems.push('{seq:n} pads to 1–8 digits');
  }
  if (!tokens.some((t) => DISTINCT.has(t[1]))) problems.push('Include {seq}, {account}, {phone} or {random:n} so usernames are unique');
  const literal = pattern.replace(TOKEN, '');
  if (literal && !/^[A-Za-z0-9._@-]*$/.test(literal)) problems.push('Only letters, numbers and . _ @ - outside tokens');
  if (pattern.length > 64) problems.push('Pattern is too long');
  return problems;
}

/** "Kasarani" → KAS, "Roysambu North Tower" → RNT. */
export function siteCode(name: string | null): string {
  const words = (name ?? '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/).filter(Boolean);
  if (!words.length) return 'NP';
  return words.length > 1 ? words.slice(0, 4).map((w) => w[0]).join('') : words[0].slice(0, 3);
}

export function renderUsername(policy: CredentialPolicy, f: UsernameFacts, random: RandomChars): string {
  const local = f.phone.startsWith('254') ? `0${f.phone.slice(3)}` : f.phone;
  const value = (token: string, n?: number): string => {
    switch (token) {
      case 'prefix':
        return policy.prefix;
      case 'seq':
        return String(f.seq).padStart(n ?? 1, '0');
      case 'account':
        return f.accountNumber;
      case 'phone':
        return local;
      case 'phone_last6':
        return local.slice(-6);
      case 'first_name':
        return (f.fullName.split(/\s+/)[0] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user';
      case 'site_code':
        return siteCode(f.siteName);
      case 'random':
        return random(UNAMBIGUOUS, n ?? 4);
      default:
        return '';
    }
  };
  const out = policy.pattern.replace(TOKEN, (_m, t: string, n?: string) => value(t, n ? Number(n) : undefined)).slice(0, 64);
  if (!USERNAME_RE.test(out)) throw new Error('Username policy produced an invalid username');
  return out;
}

export function renderPassword(policy: CredentialPolicy, username: string, random: RandomChars): string {
  if (policy.passwordMode === 'same_as_username') return username;
  return random(policy.passwordMode === 'numeric' ? '0123456789' : UNAMBIGUOUS, policy.passwordLength);
}
