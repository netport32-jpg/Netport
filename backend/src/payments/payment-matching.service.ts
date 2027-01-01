import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { conflict } from '../common/errors';
import { normalizeKePhone } from '../common/zod.pipe';
import type { Tx } from '../database/database.service';
import { customers, paymentDecisions, paymentRules, payments, tenantCollectionAccounts, type PaymentProvider, type RepeatCheck } from '../database/schema';
import { PaymentLedger, isVouched, type PaymentNotices, type PaymentRow } from './payment-ledger.service';

/** An equal payment this long before or after one without a code may be the same money. */
const REPEAT_BEFORE_MS = 30 * 60_000;
const REPEAT_AFTER_MS = 24 * 3_600_000;
/**
 * When a person gives money to a customer, they can answer the question at once, so it is asked for
 * much longer: late statements and payments typed in days afterwards. Shorter than a month, or every
 * renewal at the same price would be asked about.
 */
const ASK_STAFF_MS = 25 * 86_400_000;
/** A prompt can be paid a moment before the clocks of NetPort and M-Pesa agree that it was sent. */
const PROMPT_CLOCK_MS = 2 * 60_000;

export const normalizeAccountRef = (s: string | undefined) => (s ?? '').replace(/\s+/g, '').toUpperCase();

/**
 * Is this the phone a prompt went to? M-Pesa gives the number whole, as `2547****111`, or as its
 * SHA-256. Null when it gives nothing that can be compared.
 */
export function phoneFits(reported: string | null, prompt: string | null): boolean | null {
  const raw = (reported ?? '').trim();
  const phone = normalizeKePhone(prompt ?? '');
  if (!raw || !phone) return null;
  if (/^[0-9a-f]{64}$/i.test(raw)) return createHash('sha256').update(phone).digest('hex') === raw.toLowerCase();
  const number = /^\+?[\d*xX ]+/.exec(raw)?.[0].replace(/[+ ]/g, '') ?? '';
  const masked = /^(\d*)[*xX]+(\d*)$/.exec(number);
  if (!masked) {
    const whole = normalizeKePhone(number);
    return whole ? whole === phone : null;
  }
  const [, start, end] = masked;
  if (end.length < 3) return null;
  return phone.startsWith(start.replace(/^0/, '254')) && phone.endsWith(end);
}

/** A payment the provider reported with its code. */
export interface ReportedPayment {
  tenantId: string;
  provider: PaymentProvider;
  code: string;
  amount: number;
  cents: number;
  /** Null when a file gives no date: then any equal payment without a code may be the same one. */
  paidAt: Date | null;
  /** The provider's clock is not certain: it may have happened from this moment on. */
  earliest?: Date;
  collectionAccountId?: string;
}

/**
 * Which payment is which. Only the provider's code identifies one; amount, phone and time can
 * raise a question for staff and never answer it.
 */
@Injectable()
export class PaymentMatching {
  constructor(private readonly ledger: PaymentLedger) {}

  /** How this ISP treats an equal payment while the first has no code. */
  async repeatCheck(tx: Tx, tenantId: string): Promise<RepeatCheck> {
    const [r] = await tx.select({ mode: paymentRules.repeatCheck }).from(paymentRules).where(eq(paymentRules.tenantId, tenantId));
    return r?.mode ?? 'off';
  }

  async customerByRef(tx: Tx, ref: string): Promise<string | null> {
    if (!ref) return null;
    const [c] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(and(sql`upper(${customers.accountNumber}) = ${ref}`, isNull(customers.deletedAt)))
      .limit(1);
    return c?.id ?? null;
  }

  /** The one customer who claimed this code; null when nobody did, or more than one. */
  soleClaim(claims: PaymentRow[]): PaymentRow | null {
    return claims.length && claims.every((c) => c.customerId === claims[0].customerId) ? claims[0] : null;
  }

  /** A credited payment of the same customer and amount whose code is still unknown, locked. */
  async codelessTwin(tx: Tx, customerId: string, r: Pick<ReportedPayment, 'provider' | 'amount' | 'paidAt' | 'earliest' | 'collectionAccountId'>): Promise<PaymentRow | undefined> {
    const [p] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.customerId, customerId),
          eq(payments.provider, r.provider),
          eq(payments.amountReceived, r.amount),
          eq(payments.status, 'success'),
          isNotNull(payments.creditedAt),
          isNull(payments.providerReceipt),
          r.collectionAccountId ? sql`coalesce(${payments.collectionAccountId}, ${r.collectionAccountId}) = ${r.collectionAccountId}` : undefined,
          r.paidAt ? gte(payments.createdAt, new Date((r.earliest ?? r.paidAt).getTime() - REPEAT_BEFORE_MS)) : undefined,
          r.paidAt ? lte(payments.createdAt, new Date(r.paidAt.getTime() + REPEAT_AFTER_MS)) : undefined,
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(1)
      .for('update');
    return p;
  }

  /**
   * Credited payments the customer has now, of the same amount and without a code: each may be the
   * same money as the one staff are about to credit. Nearest in time first. Not locked: lock the
   * customer before, so that no other credit comes in between.
   */
  async codelessEquals(
    tx: Tx,
    customerId: string,
    r: { id?: string; provider: PaymentProvider; amount: number; at: Date | null; collectionAccountId?: string | null },
    except: string[] = [],
  ): Promise<PaymentRow[]> {
    const near = (col: typeof payments.paidAt | typeof payments.createdAt) => and(gte(col, new Date(r.at!.getTime() - ASK_STAFF_MS)), lte(col, new Date(r.at!.getTime() + ASK_STAFF_MS)));
    const skip = r.id ? [...except, r.id] : except;
    const rows = await tx
      .select()
      .from(payments)
      .where(
        and(
          or(eq(payments.customerId, customerId), inArray(payments.id, tx.select({ id: paymentDecisions.paymentId }).from(paymentDecisions).where(and(eq(paymentDecisions.kind, 'moved'), eq(paymentDecisions.toCustomerId, customerId))))),
          // Staff may have typed an M-Pesa or bank payment in as cash.
          or(eq(payments.provider, r.provider), eq(payments.method, 'manual')),
          eq(payments.amountReceived, r.amount),
          eq(payments.status, 'success'),
          isNotNull(payments.creditedAt),
          isNull(payments.providerReceipt),
          r.collectionAccountId ? sql`coalesce(${payments.collectionAccountId}, ${r.collectionAccountId}) = ${r.collectionAccountId}` : undefined,
          r.at ? or(near(payments.createdAt), near(payments.paidAt)) : undefined,
          skip.length ? notInArray(payments.id, skip) : undefined,
        ),
      )
      .orderBy(r.at ? sql`abs(extract(epoch from ${payments.createdAt} - ${r.at}))` : desc(payments.createdAt));
    const mine: PaymentRow[] = [];
    for (const p of rows) if ((await this.ledger.holder(tx, p)) === customerId) mine.push(p);
    return mine;
  }

  /** Payments staff already said this one is not. */
  async saidSeparate(tx: Tx, paymentId: string): Promise<string[]> {
    const rows = await tx.select({ id: paymentDecisions.relatedPaymentId }).from(paymentDecisions).where(and(eq(paymentDecisions.paymentId, paymentId), eq(paymentDecisions.kind, 'held_separate')));
    return rows.flatMap((r) => r.id ?? []);
  }

  /** Refuses until staff say what this equal payment is. Nothing is saved. */
  askStaff(first: PaymentRow): never {
    const at = first.paidAt ?? first.createdAt;
    const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'long', year: 'numeric' }).format(at);
    throw conflict('POSSIBLE_REPEAT', `This customer already got KES ${(first.amountReceived ?? first.amount).toLocaleString('en-KE')} on ${day}, for a payment without a code. Is it the same payment, or a separate one?`, {
      payment: { id: first.id, at: at.toISOString(), amount: first.amountReceived ?? first.amount, method: first.method, provider: first.provider },
    });
  }

  /**
   * Staff say `p` is the money of `first`: it is closed and never credited, and `first` gets its code.
   * Lock `first` before `p`. A code somebody only typed is not given to a payment M-Pesa confirmed:
   * the real code can still arrive for that one.
   */
  async sameMoney(tx: Tx, first: PaymentRow, p: PaymentRow, staffId: string, note: string | null, n: PaymentNotices): Promise<PaymentRow> {
    const code = p.providerReceipt ?? p.claimedReference;
    const real = !!p.providerReceipt || (!!code && !!(await this.ledger.byCode(tx, p.tenantId, p.provider, code, p.id)));
    await this.decide(tx, p, 'held_same', first.id, staffId, note);
    const closed = await this.ledger.closeAsDuplicate(tx, p, first.id, code, 'held_same');
    if (code && (real || first.method === 'manual' || first.method === 'claim')) {
      if (first.provider !== p.provider) {
        // Typed in as cash, but the code shows where it came from. The code is looked up there when it is heard again.
        await tx.update(payments).set({ provider: p.provider }).where(eq(payments.id, first.id));
        await this.ledger.event(tx, first, 'provider_corrected', first.status, { from: first.provider, to: p.provider, by: staffId });
      }
      await this.addCode(tx, { ...first, provider: p.provider }, code, p.amountReceivedCents, n);
    }
    return closed;
  }

  /**
   * Till payments carry no account number. When the code of one arrives, `one` is the prompt it
   * belongs to: the only one on this Till with the amount, sent shortly before, to a phone that fits.
   * `ask`: a prompt without a code could be it, but that is not certain.
   */
  async tillPrompt(tx: Tx, r: ReportedPayment, who: { customerId: string | null; phone: string | null }): Promise<{ one: PaymentRow } | { ask: PaymentRow; customerId: string | null } | null> {
    if (!r.paidAt || !r.collectionAccountId || r.amount <= 0) return null;
    const rows = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.collectionAccountId, r.collectionAccountId),
          sql`exists (select 1 from ${tenantCollectionAccounts} a where a.id = ${r.collectionAccountId} and a.type = 'till')`,
          eq(payments.provider, r.provider),
          eq(payments.method, 'stk'),
          isNull(payments.providerReceipt),
          sql`coalesce(${payments.amountReceived}, ${payments.amount}) = ${r.amount}`,
          // Prompts still open could be the one that was paid, so they count as possible matches too.
          or(isNotNull(payments.creditedAt), inArray(payments.status, ['pending', 'processing', 'expired'])),
          gte(payments.createdAt, new Date((r.earliest ?? r.paidAt).getTime() - REPEAT_BEFORE_MS)),
          lte(payments.createdAt, new Date(r.paidAt.getTime() + PROMPT_CLOCK_MS)),
        ),
      )
      .orderBy(desc(payments.createdAt), payments.id)
      .for('update');
    const fits = rows.filter((p) => (!who.customerId || p.customerId === who.customerId) && phoneFits(who.phone, p.phone) !== false);
    const credited = fits.filter((p) => p.creditedAt);
    // Nothing was credited yet: the prompt's own answer, or staff, will settle it.
    if (!credited.length) return null;
    const sure = (p: PaymentRow) => !!who.customerId || phoneFits(who.phone, p.phone) === true;
    if (fits.length === 1 && sure(fits[0])) return { one: fits[0] };
    const customerId = fits.every((p) => sure(p) && p.customerId === fits[0].customerId) ? fits[0].customerId : null;
    const open = credited.filter((p) => p.status === 'success');
    return open.length ? { ask: open[0], customerId } : null;
  }

  /** Records a payment that may be the same money as `first`. Nothing is credited until that is known. */
  async hold(tx: Tx, first: PaymentRow, r: ReportedPayment, row: Partial<typeof payments.$inferInsert> & Pick<typeof payments.$inferInsert, 'method'>): Promise<PaymentRow | undefined> {
    // Null on purpose when it is not even certain whose money it is.
    const customerId = row.customerId === undefined ? first.customerId : row.customerId;
    if (customerId) await this.ledger.lockCustomer(tx, customerId);
    const [p] = await tx
      .insert(payments)
      .values({
        ...row,
        tenantId: r.tenantId,
        customerId,
        collectionAccountId: r.collectionAccountId,
        provider: r.provider,
        status: 'pending_approval',
        amount: r.amount,
        amountReceived: r.amount,
        amountReceivedCents: r.cents,
        providerReceipt: r.code,
        paidAt: r.paidAt,
        heldAgainstId: first.id,
        heldAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();
    if (p) await this.ledger.event(tx, p, 'held', 'pending_approval', { reason: 'possible_repeat', against: first.id, code: r.code });
    return p;
  }

  /** The same for a payment that is already recorded and waits for a customer. */
  async holdWaiting(tx: Tx, p: PaymentRow, first: PaymentRow, customerId: string): Promise<void> {
    await tx.update(payments).set({ customerId, heldAgainstId: first.id, heldAt: new Date() }).where(eq(payments.id, p.id));
    await this.ledger.event(tx, p, 'held', p.status, { reason: 'possible_repeat', against: first.id, code: p.providerReceipt });
  }

  /** Not a repeat after all, and whose money it is stays open: back to the payments without a customer. */
  async unhold(tx: Tx, p: PaymentRow): Promise<PaymentRow> {
    const [u] = await tx.update(payments).set({ heldAgainstId: null, heldAt: null, heldAlertedAt: null }).where(eq(payments.id, p.id)).returning();
    await this.ledger.event(tx, p, 'released', p.status, { against: p.heldAgainstId });
    return u;
  }

  /** The provider names a code that is already recorded. Money never moves here. */
  async heardAgain(tx: Tx, p: PaymentRow, r: ReportedPayment, customerId: string | null, n: PaymentNotices): Promise<void> {
    if (!isVouched(p)) return;
    // Staff or another system approved a typed code; now the provider confirms that it is real.
    await tx
      .update(payments)
      .set({ amountReceivedCents: r.cents, raw: { ...(p.raw ?? {}), providerConfirmed: true } })
      .where(eq(payments.id, p.id));
    await this.ledger.event(tx, p, 'provider_confirmed', p.status, { code: r.code, amount: r.cents / 100, customerId });
    const wrongCustomer = customerId && customerId !== (await this.ledger.holder(tx, p));
    if (!wrongCustomer && r.amount === p.amountReceived) return;
    n.isp.push({
      key: `payment-mismatch:${p.id}`,
      subject: `Please check payment ${r.code}`,
      text: [
        `Your team approved the code ${r.code} for KES ${p.amountReceived}. The provider now reports that payment as KES ${r.cents / 100}${wrongCustomer ? ', sent to the account number of a different customer' : ''}.`,
        'Nothing was credited a second time.',
        wrongCustomer ? 'If it was approved for the wrong customer, open the payment and choose "Move to another customer".' : 'If the credit is too high or too low, correct it on the customer’s account.',
      ].join('\n\n'),
    });
  }

  /**
   * A payment credited without a code gets one. Whatever was waiting for that answer is settled:
   * the same code means the same money, a different one means another payment.
   */
  async addCode(tx: Tx, first: PaymentRow, code: string, cents: number | null, n: PaymentNotices): Promise<void> {
    const other = await this.ledger.byCode(tx, first.tenantId, first.provider, code, first.id);
    if (other?.creditedAt) {
      await this.ledger.event(tx, first, 'code_conflict', first.status, { code, other: other.id });
      n.isp.push({
        key: `payment-code-twice:${first.id}`,
        subject: `Payment ${code} may be credited twice`,
        text: `The provider gave the code ${code} for a payment of KES ${first.amountReceived} that was already credited, and another credited payment has the same code. Please compare the two. If they are the same money, refund one of them in NetPort.`,
      });
      return;
    }
    if (other) {
      await this.ledger.closeAsDuplicate(tx, other, first.id, code, 'duplicate_receipt');
      if (other.heldAgainstId) await this.decide(tx, other, 'held_same', first.id, null, 'The provider gave the first payment the same code');
    }
    const [named] = await tx
      .update(payments)
      .set({ providerReceipt: code, amountReceivedCents: cents ?? first.amountReceivedCents })
      .where(eq(payments.id, first.id))
      .returning();
    await this.ledger.event(tx, first, 'code_added', first.status, { code });
    await this.ledger.closeClaims(tx, named, code);
    await this.releaseHeld(tx, named, n);
  }

  /** The first payment has its own code now, so payments held against it are separate. */
  private async releaseHeld(tx: Tx, first: PaymentRow, n: PaymentNotices): Promise<void> {
    const held = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.heldAgainstId, first.id), eq(payments.status, 'pending_approval')))
      .orderBy(asc(payments.createdAt))
      .for('update');
    for (const h of held) {
      if (!h.customerId) {
        await this.decide(tx, h, 'held_separate', first.id, null, 'The first payment has a different code');
        await this.unhold(tx, h);
        continue;
      }
      // Asked about over the longer time for staff: look for another one over that time too.
      const wide = !!h.paidAt && Math.abs(h.paidAt.getTime() - first.createdAt.getTime()) > REPEAT_AFTER_MS;
      const twin =
        (await this.codelessTwin(tx, h.customerId, { provider: h.provider, amount: h.amount, paidAt: h.paidAt, collectionAccountId: h.collectionAccountId ?? undefined })) ??
        (wide ? (await this.codelessEquals(tx, h.customerId, { ...h, amount: h.amountReceived ?? h.amount, at: h.paidAt }, [first.id]))[0] : undefined);
      if (twin) {
        // Another equal payment still has no code: the question stays open, against that one.
        await tx.update(payments).set({ heldAgainstId: twin.id }).where(eq(payments.id, h.id));
        await this.ledger.event(tx, h, 'held', h.status, { reason: 'possible_repeat', against: twin.id });
        continue;
      }
      await this.decide(tx, h, 'held_separate', first.id, null, 'The first payment has a different code');
      const r = await this.ledger.confirm(tx, h.id, { amountReceived: h.amountReceived ?? h.amount });
      if (r.outcome === 'credited') n.credited.push(r);
    }
  }

  /**
   * One decision for each held payment: the database refuses a second. A payment that went back to
   * the unmatched ones can be asked about again, and that answer is kept in its history.
   */
  async decide(tx: Tx, p: PaymentRow, kind: 'held_separate' | 'held_same', firstId: string, staffId: string | null, reason: string | null): Promise<void> {
    const made = await tx
      .insert(paymentDecisions)
      .values({ tenantId: p.tenantId, paymentId: p.id, kind, relatedPaymentId: firstId, amount: p.amountReceived ?? p.amount, decidedById: staffId, reason })
      .onConflictDoNothing()
      .returning({ id: paymentDecisions.id });
    if (!made.length) await this.ledger.event(tx, p, 'decided_again', p.status, { kind, against: firstId, by: staffId, reason });
  }

  /** The waiting prompt this payment answers, by customer and amount, locked. */
  async openPrompt(tx: Tx, customerId: string, r: ReportedPayment): Promise<PaymentRow | undefined> {
    const at = (r.paidAt ?? new Date()).getTime();
    const [p] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.customerId, customerId),
          eq(payments.provider, r.provider),
          eq(payments.method, 'stk'),
          eq(payments.amount, r.amount),
          isNull(payments.providerReceipt),
          isNull(payments.creditedAt),
          ne(payments.status, 'duplicate'),
          gte(payments.createdAt, new Date(at - REPEAT_BEFORE_MS)),
          lte(payments.createdAt, new Date(at + REPEAT_AFTER_MS)),
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(1)
      .for('update');
    return p;
  }
}
