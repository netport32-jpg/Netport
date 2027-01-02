import { and, eq, sql } from 'drizzle-orm';
import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { taxPracticeReceipts } from '../database/schema';
import { TaxDocumentRefused, TaxNumberTaken, TaxProvider, TaxProviderDown, type TaxAnswer, type TaxKey, type TaxListed, type TaxSale } from './tax-provider';
import { KRA_PIN } from './tax-rules';

type Receipt = typeof taxPracticeReceipts.$inferSelect;
/** What a made-up KRA does wrong, decided by the practice run for each message. */
export type PracticeFault = 'none' | 'silent' | 'lost_reply' | 'down';

/**
 * A made-up provider and KRA for practice. It keeps its own books, so a practice run can compare
 * them with ours. It never talks to anybody and its receipts are worth nothing.
 */
@Injectable()
export class PracticeKra extends TaxProvider {
  readonly name = 'Practice';
  /** Set by the practice run: the fault for the next message. Without a run nothing goes wrong. */
  faults = new Map<string, (sale: TaxSale | null, now: Date) => PracticeFault>();

  constructor(private readonly db: DatabaseService) {
    super();
  }

  async check() {
    return { pin: 'P000000000X', name: 'Practice shop' };
  }

  async send(k: TaxKey, s: TaxSale, now: Date): Promise<TaxAnswer> {
    const fault = this.faults.get(k.key)?.(s, now) ?? 'none';
    if (fault === 'down') throw new TaxProviderDown('Practice: the provider is off', false);
    if (fault === 'silent') throw new TaxProviderDown('Practice: no answer, and nothing arrived', true);
    if (s.saleDate > now.toISOString().slice(0, 10)) throw new TaxDocumentRefused('Practice: the sale date is in the future');
    if (s.buyer && !KRA_PIN.test(s.buyer.pin)) throw new TaxDocumentRefused('Practice: the customer KRA PIN is wrong');
    if (s.priceCents - s.discountCents !== s.amountCents) throw new TaxDocumentRefused('Practice: the amounts do not add up');
    const saved = await this.db.asSystem(async (tx) => {
      if (s.original) {
        const [o] = await tx.select().from(taxPracticeReceipts).where(and(eq(taxPracticeReceipts.runId, k.key), eq(taxPracticeReceipts.id, s.original.providerId)));
        if (!o || o.kind !== 'invoice' || o.readyAt > now) throw new TaxDocumentRefused('Practice: the first invoice is not known');
        const [{ credited }] = await tx
          .select({ credited: sql<string>`coalesce(sum(${taxPracticeReceipts.amountCents}), 0)` })
          .from(taxPracticeReceipts)
          .where(and(eq(taxPracticeReceipts.runId, k.key), eq(taxPracticeReceipts.originalId, o.id)));
        if (Number(credited) + s.amountCents > o.amountCents) throw new TaxDocumentRefused('Practice: more is credited than was invoiced');
      }
      const [row] = await tx
        .insert(taxPracticeReceipts)
        .values({
          runId: k.key,
          reference: s.number,
          id: `practice_${s.number}`,
          kind: s.kind,
          originalId: s.original?.providerId,
          amountCents: s.amountCents,
          taxCents: s.taxCents,
          saleDate: s.saleDate,
          readyAt: new Date(now.getTime() + 60_000),
        })
        .onConflictDoNothing()
        .returning();
      return row;
    });
    if (!saved) throw new TaxNumberTaken('Practice: this number was used');
    if (fault === 'lost_reply') throw new TaxProviderDown('Practice: it arrived, but the answer was lost', true);
    return this.answer(saved, now);
  }

  private answer(r: Receipt, now: Date): TaxAnswer {
    if (r.readyAt > now) return { state: 'sent', providerId: r.id };
    return {
      state: 'accepted',
      providerId: r.id,
      amountCents: r.amountCents,
      kra: { number: r.reference, serial: 'PRACTICE', signature: 'PRACTICE-NOT-VALID', internal: 'PRACTICE', url: null },
    };
  }

  private down(k: TaxKey, now: Date) {
    if (this.faults.get(k.key)?.(null, now) === 'down') throw new TaxProviderDown('Practice: the provider is off', false);
  }

  async get(k: TaxKey, providerId: string, now: Date): Promise<TaxAnswer> {
    this.down(k, now);
    const [r] = await this.db.asSystem((tx) => tx.select().from(taxPracticeReceipts).where(and(eq(taxPracticeReceipts.runId, k.key), eq(taxPracticeReceipts.id, providerId))));
    if (!r) throw new TaxDocumentRefused('Practice: not found');
    return this.answer(r, now);
  }

  async find(k: TaxKey, number: string, _kind: TaxSale['kind'], _since: string, now: Date): Promise<TaxAnswer | null> {
    this.down(k, now);
    const [r] = await this.db.asSystem((tx) => tx.select().from(taxPracticeReceipts).where(and(eq(taxPracticeReceipts.runId, k.key), eq(taxPracticeReceipts.reference, number))));
    return r ? this.answer(r, now) : null;
  }

  async list(k: TaxKey): Promise<TaxListed[]> {
    const rows = await this.db.asSystem((tx) => tx.select().from(taxPracticeReceipts).where(eq(taxPracticeReceipts.runId, k.key)));
    return rows.map((r) => ({ number: r.reference, providerId: r.id, amountCents: r.amountCents }));
  }
}
