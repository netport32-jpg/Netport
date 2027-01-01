import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { AuditService, type AuditEntry } from '../../audit/audit.service';
import { BillingService } from '../../billing/billing.service';
import { conflict, forbidden, notFound } from '../../common/errors';
import type { StaffPrincipal } from '../../common/principal';
import { assertStepUp } from '../../common/step-up';
import { DatabaseService, type Tx } from '../../database/database.service';
import { approvalRequests, customerCredits, customers, staffUsers, tenantSettings } from '../../database/schema';
import { ReversalsService } from '../../payments/reversals.service';

/** Requests above someone's limit wait this long for a second person. */
export const APPROVAL_TTL_HOURS = 72;
export const DEFAULT_CREDIT_LIMIT_KES = 5000;
const kes = (n: number) => `KES ${n.toLocaleString('en-KE')}`;

type Approval = typeof approvalRequests.$inferSelect;
interface CreditPayload extends Record<string, unknown> {
  /**
   * The server version before this one only knows extensions. These two make it refuse to approve
   * a credit request, instead of reading it as one, while both versions run during a release.
   */
  mode: 'until';
  until: string;
  creditKes: number;
  note: string;
  requestKey: string;
}
export type CreditResult =
  | { status: 'applied'; balance: number; settledInvoices: string[] }
  | { status: 'pending_approval'; approvalId: string; message: string };

/**
 * Money put on, or taken off, a customer's account by hand. One person may do so up to the ISP's
 * daily limit; the rest waits for somebody else. Giving and taking are counted apart, so taking
 * money back never makes room to give more, and nobody empties accounts alone either.
 */
@Injectable()
export class CreditService {
  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
    private readonly reversals: ReversalsService,
  ) {}

  private async limit(tx: Tx, tenantId: string): Promise<number> {
    const [s] = await tx.select({ n: tenantSettings.staffCreditDailyLimit }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return s?.n ?? DEFAULT_CREDIT_LIMIT_KES;
  }

  /** What this person gave and took by hand today (Nairobi day), without a second person. */
  private async today(tx: Tx, staffId: string): Promise<{ given: number; taken: number }> {
    const [r] = await tx
      .select({
        given: sql<number>`coalesce(sum(${customerCredits.amount}) filter (where ${customerCredits.amount} > 0), 0)::int`,
        taken: sql<number>`coalesce(-sum(${customerCredits.amount}) filter (where ${customerCredits.amount} < 0), 0)::int`,
      })
      .from(customerCredits)
      .where(
        and(
          eq(customerCredits.createdById, staffId),
          eq(customerCredits.kind, 'adjustment'),
          sql`${customerCredits.requestKey} is not null`,
          isNull(customerCredits.approvalId),
          sql`${customerCredits.createdAt} >= date_trunc('day', now() at time zone 'Africa/Nairobi') at time zone 'Africa/Nairobi'`,
        ),
      );
    return r;
  }

  private async lockCustomer(tx: Tx, id: string) {
    const [c] = await tx.select({ id: customers.id, deletedAt: customers.deletedAt }).from(customers).where(eq(customers.id, id)).for('update');
    if (!c || c.deletedAt) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
  }

  async adjust(staff: StaffPrincipal, customerId: string, b: { amount: number; note: string; requestKey?: string }): Promise<CreditResult> {
    const requestKey = b.requestKey ?? randomUUID();
    const size = Math.abs(b.amount);
    const logs: AuditEntry[] = [];
    const result = await this.db.tx(async (tx): Promise<CreditResult> => {
      await this.lockCustomer(tx, customerId);
      const again = await this.replay(tx, staff, customerId, b.amount, requestKey);
      if (again) return again;
      // Two requests of one person wait for each other here, so together they cannot pass the limit.
      await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.id, staff.id)).for('no key update');
      const limit = await this.limit(tx, staff.tenantId);
      const today = await this.today(tx, staff.id);
      const used = b.amount > 0 ? today.given : today.taken;
      if (used + size <= limit) {
        const done = await this.post(tx, { tenantId: staff.tenantId, customerId, amount: b.amount, note: b.note, staffId: staff.id, requestKey, approvalId: null });
        logs.push({ action: 'customer.credit_adjust', targetType: 'customer', targetId: customerId, metadata: { amount: b.amount, note: b.note, balance: done.balance } });
        return { status: 'applied', ...done };
      }
      logs.push(...(await this.expire(tx, customerId)));
      const payload: CreditPayload = { mode: 'until', until: '2000-01-01T00:00:00.000Z', creditKes: b.amount, note: b.note, requestKey };
      const [a] = await tx
        .insert(approvalRequests)
        .values({ tenantId: staff.tenantId, kind: 'credit', customerId, payload, magnitude: size, reason: 'credit', requestedById: staff.id, expiresAt: new Date(Date.now() + APPROVAL_TTL_HOURS * 3_600_000) })
        .onConflictDoNothing()
        .returning({ id: approvalRequests.id });
      if (!a) throw conflict('APPROVAL_PENDING', 'A credit change for this customer is already waiting for approval. Decide on that one first.');
      logs.push({ action: 'customer.credit_requested', targetType: 'customer', targetId: customerId, metadata: { approvalId: a.id, amount: b.amount, note: b.note, limit, usedToday: used } });
      return { status: 'pending_approval', approvalId: a.id, message: this.waits(b.amount, limit, used) };
    });
    for (const l of logs) await this.audit.record(l);
    return result;
  }

  private waits(amount: number, limit: number, used: number): string {
    const verb = amount > 0 ? 'add' : 'take off';
    return `You can ${verb} ${kes(limit)} a day on your own${used ? ` and already did ${kes(used)} today` : ''}. This waits until someone else approves it. Nothing has changed on the account yet.`;
  }

  /** The same click arriving twice (a slow connection, a retry) gets the first answer. */
  private async replay(tx: Tx, staff: StaffPrincipal, customerId: string, amount: number, requestKey: string): Promise<CreditResult | null> {
    const different = () => conflict('REQUEST_KEY_USED', 'This was already sent with other details. Close the window and try again.');
    const [line] = await tx
      .select({ customerId: customerCredits.customerId, amount: customerCredits.amount })
      .from(customerCredits)
      .where(and(eq(customerCredits.tenantId, staff.tenantId), eq(customerCredits.requestKey, requestKey)));
    if (line) {
      if (line.customerId !== customerId || line.amount !== amount) throw different();
      return { status: 'applied', balance: await this.billing.balance(tx, customerId), settledInvoices: [] };
    }
    const [a] = await tx
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.tenantId, staff.tenantId), eq(approvalRequests.kind, 'credit'), eq(approvalRequests.customerId, customerId), sql`${approvalRequests.payload}->>'requestKey' = ${requestKey}`));
    if (!a) return null;
    if ((a.payload as CreditPayload).creditKes !== amount) throw different();
    return { status: 'pending_approval', approvalId: a.id, message: a.status === 'requested' ? 'This already waits for approval.' : `This request was already ${a.status}.` };
  }

  /** The one way a credit changed by hand reaches the account. */
  private async post(tx: Tx, c: { tenantId: string; customerId: string; amount: number; note: string; staffId: string | null; requestKey: string; approvalId: string | null }) {
    await tx.insert(customerCredits).values({
      tenantId: c.tenantId,
      customerId: c.customerId,
      amount: c.amount,
      kind: 'adjustment',
      note: c.note,
      createdById: c.staffId,
      requestKey: c.requestKey,
      approvalId: c.approvalId,
    });
    const settlement = c.amount > 0 ? await this.billing.settle(tx, c.tenantId, c.customerId, { nextPeriod: 'unless_paused' }) : null;
    return { balance: await this.billing.balance(tx, c.customerId), settledInvoices: settlement?.paidInvoiceIds ?? [] };
  }

  /** Requests nobody decided on in time. Returns what to write to the audit log after the commit. */
  async expire(tx: Tx, customerId?: string): Promise<AuditEntry[]> {
    const gone = await tx
      .update(approvalRequests)
      .set({ status: 'expired' })
      .where(and(eq(approvalRequests.status, 'requested'), lt(approvalRequests.expiresAt, new Date()), customerId ? and(eq(approvalRequests.customerId, customerId), eq(approvalRequests.kind, 'credit')) : undefined))
      .returning();
    return gone.map((a) => this.ended(a, 'expired'));
  }

  ended(a: Approval, how: 'expired' | 'rejected' | 'cancelled', note?: string): AuditEntry {
    return {
      action: `customer.${a.kind === 'credit' ? 'credit' : 'extend'}_${how}`,
      targetType: 'customer',
      targetId: a.customerId,
      tenantId: a.tenantId,
      metadata: { approvalId: a.id, requestedById: a.requestedById, ...(a.kind === 'credit' ? { amount: (a.payload as CreditPayload).creditKes } : { seconds: a.magnitude }), ...(note ? { note } : {}) },
    };
  }

  /** Approves or rejects one credit request. The caller checked that this person may approve credit. */
  async decide(staff: StaffPrincipal, id: string, approve: boolean, note?: string) {
    const logs: AuditEntry[] = [];
    const result = await this.db.tx(async (tx) => {
      const [seen] = await tx.select({ customerId: approvalRequests.customerId }).from(approvalRequests).where(eq(approvalRequests.id, id));
      // Always the customer first: giving credit takes the two locks in this order too.
      if (seen?.customerId) await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, seen.customerId)).for('update');
      const [a] = await tx.select().from(approvalRequests).where(eq(approvalRequests.id, id)).for('update');
      if (!a?.customerId) throw notFound('Approval request', 'APPROVAL_NOT_FOUND');
      if (a.status !== 'requested') throw conflict('APPROVAL_NOT_PENDING', `This request is already ${a.status}`);
      if (a.expiresAt < new Date()) {
        logs.push(...(await this.expire(tx, a.customerId)));
        return null;
      }
      const own = a.requestedById === staff.id;
      if (own && !approve) throw forbidden('This is your own request. Cancel it instead.', 'MAKER_CHECKER');
      if (own) await this.assertAlone(tx, staff);
      const p = a.payload as CreditPayload;
      await tx
        .update(approvalRequests)
        .set({ status: approve ? 'approved' : 'rejected', decidedById: staff.id, decidedAt: new Date(), decisionNote: note ?? null })
        .where(eq(approvalRequests.id, id));
      if (!approve) {
        logs.push(this.ended(a, 'rejected', note));
        return { status: 'rejected' as const };
      }
      await this.lockCustomer(tx, a.customerId);
      const done = await this.post(tx, { tenantId: a.tenantId, customerId: a.customerId, amount: p.creditKes, note: p.note, staffId: a.requestedById, requestKey: p.requestKey, approvalId: a.id });
      logs.push({
        action: 'customer.credit_approved',
        targetType: 'customer',
        targetId: a.customerId,
        metadata: { approvalId: id, amount: p.creditKes, reason: p.note, requestedById: a.requestedById, balance: done.balance, ...(own ? { selfApproved: true } : {}), ...(note ? { note } : {}) },
      });
      return { status: 'approved' as const, ...done };
    });
    for (const l of logs) await this.audit.record(l);
    if (!result) throw conflict('APPROVAL_EXPIRED', 'This request expired. Ask for it again.');
    return result;
  }

  /** The same rule as refunds: only an owner who works alone approves their own, after confirming it is them. */
  private async assertAlone(tx: Tx, staff: StaffPrincipal) {
    try {
      await this.reversals.assertMayApprove(tx, staff, staff.id);
    } catch (err) {
      if ((err as { getResponse?: () => { error?: string } }).getResponse?.().error === 'MAKER_CHECKER') throw forbidden('Someone else must approve your own request', 'MAKER_CHECKER');
      throw err;
    }
  }

  // ----------------------------------------------------------------- the daily limit

  async limits(staff: StaffPrincipal) {
    return this.db.tx(async (tx) => {
      const today = await this.today(tx, staff.id);
      return { limitKes: await this.limit(tx, staff.tenantId), givenTodayKes: today.given, takenTodayKes: today.taken, canChange: staff.isOwner && !staff.support };
    });
  }

  async setLimit(staff: StaffPrincipal, limitKes: number) {
    if (!staff.isOwner || staff.support) throw forbidden('Only the owner can change this limit', 'OWNER_ONLY');
    assertStepUp(staff);
    const from = await this.db.tx(async (tx) => {
      const [s] = await tx.select({ n: tenantSettings.staffCreditDailyLimit }).from(tenantSettings).where(eq(tenantSettings.tenantId, staff.tenantId)).for('update');
      if (!s) throw notFound('Settings', 'SETTINGS_NOT_FOUND');
      await tx.update(tenantSettings).set({ staffCreditDailyLimit: limitKes }).where(eq(tenantSettings.tenantId, staff.tenantId));
      return s.n;
    });
    await this.audit.record({ action: 'settings.credit_limit', targetType: 'tenant', targetId: staff.tenantId, metadata: { from, to: limitKes } });
    return this.limits(staff);
  }
}
