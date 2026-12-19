import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.service';
import { customers, nasDevices, serviceAccounts, sites, tenantCounters, tenantSettings, DEFAULT_USERNAME_POLICIES, type CredentialPolicy } from '../../database/schema';
import { encryptSecret, randomChars } from '../../common/crypto';
import { notFound } from '../../common/errors';
import { renderPassword, renderUsername, type UsernameFacts } from './username-policy';

const MAX_ATTEMPTS = 5;

/** Generates service-account credentials from the tenant's policy (§24). */
@Injectable()
export class CredentialsService {
  async policy(tx: Tx, tenantId: string, type: 'pppoe' | 'hotspot'): Promise<CredentialPolicy> {
    const [s] = await tx.select({ p: tenantSettings.usernamePolicies }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return (s?.p ?? DEFAULT_USERNAME_POLICIES)[type];
  }

  /** Atomic per-tenant sequence (upsert-increment; concurrent callers never share a value). */
  async nextSeq(tx: Tx, tenantId: string, key: string): Promise<number> {
    const [row] = await tx
      .insert(tenantCounters)
      .values({ tenantId, key, value: 1 })
      .onConflictDoUpdate({ target: [tenantCounters.tenantId, tenantCounters.key], set: { value: sql`${tenantCounters.value} + 1` } })
      .returning({ value: tenantCounters.value });
    return row.value;
  }

  private async facts(tx: Tx, customerId: string, nasId: string): Promise<Omit<UsernameFacts, 'seq'>> {
    const [c] = await tx.select({ accountNumber: customers.accountNumber, phone: customers.phone, fullName: customers.fullName }).from(customers).where(eq(customers.id, customerId));
    if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    const [n] = await tx.select({ siteName: sites.name }).from(nasDevices).leftJoin(sites, eq(sites.id, nasDevices.siteId)).where(eq(nasDevices.id, nasId));
    return { ...c, siteName: n?.siteName ?? null };
  }

  /**
   * A username free in this tenant plus a password per policy. Patterns without {seq}/{random}
   * can repeat across service types (e.g. {phone} for PPPoE and hotspot): a numeric suffix
   * is added on collision.
   */
  /** A password per policy for a username staff typed themselves. */
  async passwordFor(tx: Tx, tenantId: string, type: 'pppoe' | 'hotspot', username: string): Promise<string> {
    return renderPassword(await this.policy(tx, tenantId, type), username, randomChars);
  }

  async generate(tx: Tx, tenantId: string, input: { type: 'pppoe' | 'hotspot'; customerId: string; nasId: string }) {
    const policy = await this.policy(tx, tenantId, input.type);
    const base = await this.facts(tx, input.customerId, input.nasId);
    const usesSeq = /\{seq(:\d+)?\}/.test(policy.pattern);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const seq = usesSeq ? await this.nextSeq(tx, tenantId, `username:${input.type}`) : 0;
      const raw = renderUsername(policy, { ...base, seq }, randomChars);
      const username = attempt === 0 || usesSeq ? raw : `${raw}-${attempt + 1}`.slice(0, 64);
      const [taken] = await tx.select({ id: serviceAccounts.id }).from(serviceAccounts).where(eq(serviceAccounts.username, username)).limit(1);
      if (!taken) return { username, password: renderPassword(policy, username, randomChars) };
    }
    throw new Error('Could not find a free username; adjust the username policy');
  }

  /**
   * The customer's service account of `type`, created from the policy when missing (captive
   * portal sign-ups). Returns the password only when it was just created.
   */
  async ensureAccount(tx: Tx, tenantId: string, input: { type: 'pppoe' | 'hotspot'; customerId: string; nasId: string; active: boolean }) {
    const [existing] = await tx
      .select()
      .from(serviceAccounts)
      .where(and(eq(serviceAccounts.customerId, input.customerId), eq(serviceAccounts.type, input.type)))
      .limit(1);
    if (existing) return { account: existing, password: null };
    const { username, password } = await this.generate(tx, tenantId, input);
    const [account] = await tx
      .insert(serviceAccounts)
      .values({ tenantId, customerId: input.customerId, nasId: input.nasId, type: input.type, username, passwordEnc: encryptSecret(password, tenantId), status: input.active ? 'active' : 'suspended' })
      .returning();
    return { account, password };
  }
}
