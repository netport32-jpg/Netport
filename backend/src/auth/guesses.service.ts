import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { currentStore } from '../common/context';
import { DatabaseService } from '../database/database.service';
import { sessions, signInGuesses, type PrincipalType } from '../database/schema';

const WINDOW_MINUTES = 15;
/** Wrong passwords for one account from one address. */
export const TRIES_PER_ADDRESS = 5;
/** Wrong passwords for one account from all addresses together: someone is using many. */
export const TRIES_PER_ACCOUNT = 20;
/** After this many, a customer also proves they are not a robot. */
export const TRIES_BEFORE_ROBOT_CHECK = 3;
const EVERYWHERE = '*';
const KNOWN_ADDRESS_DAYS = 30;

export type GuessedAccount = { kind: 'staff' | 'platform'; name: string } | { kind: 'customer' | 'reseller'; tenantId: string; name: string };

export interface Guess {
  allowed: boolean;
  /** This try used up the allowance: tell the person, once. */
  last: boolean;
}

/** One home or phone holds a whole IPv6 /64, so its addresses count as one. */
export function addressKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const plain = ip.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!isIPv6(plain)) return plain;
  const [head, tail = ''] = plain.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = plain.includes('::') ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${full.slice(0, 4).map((p) => p.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** The same for accounts that exist and ones that do not, so the limits never tell which is which. */
const hashOf = (a: GuessedAccount) => createHash('sha256').update([a.kind, 'tenantId' in a ? a.tenantId : '', a.name.trim().toLowerCase()].join('|')).digest('base64url');

/**
 * Limits password guessing. Each try is counted before the password is looked at, so guesses sent
 * at the same moment cannot pass together. The address that guesses is stopped first; only
 * guessing from many addresses stops the account, and never for an address this person has signed
 * in from lately.
 */
@Injectable()
export class GuessesService {
  constructor(private readonly db: DatabaseService) {}

  private async count(key: string, address: string): Promise<number> {
    const fresh = sql`${signInGuesses.startedAt} < now() - make_interval(mins => ${WINDOW_MINUTES})`;
    const [row] = await this.db.asSystem((tx) =>
      tx
        .insert(signInGuesses)
        .values({ accountHash: key, address })
        .onConflictDoUpdate({
          target: [signInGuesses.accountHash, signInGuesses.address],
          set: { tries: sql`case when ${fresh} then 1 else ${signInGuesses.tries} + 1 end`, startedAt: sql`case when ${fresh} then now() else ${signInGuesses.startedAt} end` },
        })
        .returning({ tries: signInGuesses.tries }),
    );
    return row.tries;
  }

  /** `owners`: the accounts behind this name, to recognise the person's own address. */
  async take(account: GuessedAccount, owners: { type: PrincipalType; ids: string[] }): Promise<Guess> {
    const key = hashOf(account);
    const ip = currentStore()?.ip;
    const here = await this.count(key, addressKey(ip));
    if (here > TRIES_PER_ADDRESS) return { allowed: false, last: false };
    const all = await this.count(key, EVERYWHERE);
    const allowed = all <= TRIES_PER_ACCOUNT || (await this.signedInFrom(owners, ip));
    return { allowed, last: here === TRIES_PER_ADDRESS || all === TRIES_PER_ACCOUNT };
  }

  private async signedInFrom(owners: { type: PrincipalType; ids: string[] }, ip: string | undefined): Promise<boolean> {
    if (!ip || !owners.ids.length) return false;
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.principalType, owners.type), inArray(sessions.principalId, owners.ids), eq(sessions.ip, ip), gt(sessions.createdAt, sql`now() - make_interval(days => ${KNOWN_ADDRESS_DAYS})`)))
        .limit(1),
    );
    return !!row;
  }

  /** The right password came from here. */
  async forgive(account: GuessedAccount): Promise<void> {
    await this.db.asSystem((tx) => tx.delete(signInGuesses).where(and(eq(signInGuesses.accountHash, hashOf(account)), inArray(signInGuesses.address, [addressKey(currentStore()?.ip), EVERYWHERE]))));
  }

  /** A new password was set by the real person: they can use it at once, from anywhere. */
  async clear(accounts: GuessedAccount[]): Promise<void> {
    if (accounts.length) await this.db.asSystem((tx) => tx.delete(signInGuesses).where(inArray(signInGuesses.accountHash, accounts.map(hashOf))));
  }

  /** How often this address got this account wrong lately. */
  async wrongTries(account: GuessedAccount): Promise<number> {
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({ tries: signInGuesses.tries })
        .from(signInGuesses)
        .where(and(eq(signInGuesses.accountHash, hashOf(account)), eq(signInGuesses.address, addressKey(currentStore()?.ip)), gt(signInGuesses.startedAt, sql`now() - make_interval(mins => ${WINDOW_MINUTES})`))),
    );
    return row?.tries ?? 0;
  }

  /** A small allowance for each address, for when something outside NetPort is down. */
  async allowance(what: string, limit: number): Promise<boolean> {
    return (await this.count(`allowance|${what}`, addressKey(currentStore()?.ip))) <= limit;
  }
}
