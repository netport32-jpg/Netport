import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, lt, notInArray } from 'drizzle-orm';
import { conflict, isUniqueViolation, notFound } from '../common/errors';
import { scrubText } from '../common/scrub';
import { DatabaseService } from '../database/database.service';
import { taxDocuments, taxLines, taxPracticeReceipts, taxPracticeRuns, taxSellers, type PracticeCheck, type TaxCode } from '../database/schema';
import { QUEUES, QueueService } from '../queues/queue.service';
import { PracticeKra, type PracticeFault } from './practice-kra';
import { TaxPlanner, type Seller, type TaxEvent } from './tax-planner.service';
import { TaxSender } from './tax-sender.service';
import { kenyaDay, kenyaMidnight, PRACTICE_PAYMENTS, TAX_RATES, taxInside } from './tax-rules';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STUCK_MS = 15 * MINUTE;
const KEEP_RUNS = 5;
/** The made-up provider is switched off from hour 12 to hour 36 of the run. */
const OFF_FROM = 12;
const OFF_TO = 36;
const SALES_HOURS = 48;
const ALL_HOURS = 60;

const PACKAGES: { key: string; name: string; price: number; code: TaxCode; late?: boolean }[] = [
  { key: 'practice:home10', name: 'Home 10 Mbps', price: 2000, code: 'B' },
  { key: 'practice:home20', name: 'Home 20 Mbps', price: 3500, code: 'B' },
  { key: 'practice:school', name: 'School link', price: 9000, code: 'A' },
  // The seller forgot this one and chooses its code only later: its invoices must wait, not go out wrong.
  { key: 'practice:new', name: 'New package', price: 1499, code: 'B', late: true },
];

/** The same "chance" in every run, so a result can be looked at again. */
function dice(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return x / 2_147_483_648;
  };
}

interface Case {
  events: TaxEvent[];
  at: number;
  kind: string;
  paidCents: number;
  creditedCents: number;
  invoices: number;
  creditNotes: number;
}

/**
 * Two hundred made-up payments against a made-up KRA that loses answers, stays silent and is off for a
 * whole day, on a clock that runs fast. At the end the books of both sides are compared with a third
 * count, made before anything was sent. The sending code is the real one; only KRA is made up.
 */
@Injectable()
export class TaxPractice {
  private readonly logger = new Logger(TaxPractice.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly planner: TaxPlanner,
    private readonly sender: TaxSender,
    private readonly kra: PracticeKra,
    private readonly queue: QueueService,
  ) {}

  private async seller(): Promise<Seller> {
    return this.db.asSystem(async (tx) => {
      await tx
        .insert(taxSellers)
        .values({ kind: 'practice', numberPrefix: 'PRACTICE', registeredName: 'Practice shop', kraPin: 'P000000000X', address: 'Nowhere', vatRegistered: true })
        .onConflictDoNothing();
      const [s] = await tx.select().from(taxSellers).where(eq(taxSellers.kind, 'practice'));
      return s;
    });
  }

  async last(limit = KEEP_RUNS) {
    const rows = await this.db.asSystem((tx) => tx.select().from(taxPracticeRuns).orderBy(desc(taxPracticeRuns.startedAt)).limit(limit));
    return rows.map((r) => ({ id: r.id, status: r.status, payments: r.payments, results: r.results ?? [], byName: r.byName, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null }));
  }

  async start(byName: string) {
    await this.seller();
    const run = await this.db
      .asSystem(async (tx) => {
        await tx.update(taxPracticeRuns).set({ status: 'failed', finishedAt: new Date(), results: [{ key: 'stopped', label: 'The run was finished', ok: false, detail: 'It stopped half way, for example because NetPort restarted. Run it again.' }] }).where(and(eq(taxPracticeRuns.status, 'running'), lt(taxPracticeRuns.startedAt, new Date(Date.now() - STUCK_MS))));
        return (await tx.insert(taxPracticeRuns).values({ payments: PRACTICE_PAYMENTS, byName }).returning())[0];
      })
      .catch((err) => {
        if (isUniqueViolation(err)) throw conflict('TAX_PRACTICE_RUNNING', 'A practice run is going on. Wait until it is finished.');
        throw err;
      });
    await this.queue.add(QUEUES.billing, 'tax-practice', { runId: run.id }, { jobId: `tax-practice:${run.id}`, attempts: 1 });
    return (await this.last(1))[0];
  }

  private cases(run: string, base: number): Case[] {
    const roll = dice(20_270_102);
    const out: Case[] = [];
    let sale = 0;
    for (let i = 0; sale < PRACTICE_PAYMENTS; i++) {
      const p = PACKAGES[Math.floor(roll() * PACKAGES.length)];
      const at = base + Math.floor((roll() * SALES_HOURS * 60 - 1) + 1) * MINUTE;
      const hasPin = roll() < 0.2;
      const event = (n: string, amount: number, when: number, extra: Partial<TaxEvent> = {}): TaxEvent => ({
        sourceKey: `${run}:pay:${n}`,
        kind: 'invoice',
        soldAt: new Date(when),
        lineKey: p.key,
        description: `Internet: ${p.name}`,
        amountCents: amount,
        payCode: '06',
        buyerName: `Customer ${i + 1}`,
        buyerPin: hasPin ? 'P051234567A' : null,
        runId: run,
        ...extra,
      });
      const full = p.price * 100;
      const kind = i % 10;
      if (kind === 3 && sale + 2 <= PRACTICE_PAYMENTS) {
        // One bill paid in two parts: two payments, two invoices.
        const part = Math.floor(full / 300) * 100;
        out.push({ at, kind: 'parts', events: [event(`${i}a`, part, at), event(`${i}b`, full - part, at + 3 * HOUR)], paidCents: full, creditedCents: 0, invoices: 2, creditNotes: 0 });
        sale += 2;
        continue;
      }
      sale++;
      if (kind === 5 || kind === 6) {
        const back = kind === 5 ? full : Math.floor(full / 200) * 100;
        const first = event(`${i}`, full, at);
        out.push({ at, kind: kind === 5 ? 'refund' : 'part_refund', events: [first, { ...first, sourceKey: `${run}:back:${i}`, kind: 'credit_note', originalKey: first.sourceKey, reason: 'Refund', soldAt: new Date(at + 2 * HOUR), amountCents: back }], paidCents: full, creditedCents: back, invoices: 1, creditNotes: 1 });
      } else if (kind === 8) {
        const discount = Math.floor(full / 1000) * 100;
        out.push({ at, kind: 'discount', events: [event(`${i}`, full - discount, at, { discountCents: discount })], paidCents: full - discount, creditedCents: 0, invoices: 1, creditNotes: 0 });
      } else out.push({ at, kind: 'plain', events: [event(`${i}`, full, at)], paidCents: full, creditedCents: 0, invoices: 1, creditNotes: 0 });
    }
    return out;
  }

  /** The background part. */
  async execute(runId: string): Promise<'passed' | 'failed'> {
    const [run] = await this.db.asSystem((tx) => tx.select().from(taxPracticeRuns).where(eq(taxPracticeRuns.id, runId)));
    if (!run) throw notFound('Practice run');
    if (run.status !== 'running') return run.status;
    let results: PracticeCheck[];
    try {
      results = await this.play(runId);
    } catch (err) {
      this.logger.error({ runId, err: scrubText((err as Error).message) }, 'The tax practice run broke');
      results = [{ key: 'broken', label: 'The run was finished', ok: false, detail: 'NetPort itself made a mistake during the run. Nothing real was sent. Tell the developer.' }];
    } finally {
      this.kra.faults.delete(runId);
    }
    const status = results.every((r) => r.ok) ? 'passed' : 'failed';
    await this.db.asSystem(async (tx) => {
      await tx.update(taxPracticeRuns).set({ status, results, finishedAt: new Date() }).where(eq(taxPracticeRuns.id, runId));
      const keep = (await tx.select({ id: taxPracticeRuns.id }).from(taxPracticeRuns).orderBy(desc(taxPracticeRuns.startedAt)).limit(KEEP_RUNS)).map((r) => r.id);
      await tx.delete(taxDocuments).where(and(eq(taxDocuments.environment, 'practice'), eq(taxDocuments.kind, 'credit_note'), notInArray(taxDocuments.runId, keep)));
      await tx.delete(taxPracticeRuns).where(notInArray(taxPracticeRuns.id, keep));
    });
    return status;
  }

  private async play(runId: string): Promise<PracticeCheck[]> {
    // The made-up days lie in the past, so that no real clock comes into it.
    const base = kenyaMidnight(kenyaDay(new Date(Date.now() - 4 * 24 * HOUR))).getTime();
    const hourOf = (now: Date) => (now.getTime() - base) / HOUR;
    const cases = this.cases(runId, base);
    const events = cases.flatMap((c) => c.events).sort((a, b) => a.soldAt.getTime() - b.soldAt.getTime());
    const seller = await this.seller();
    await this.db.asSystem(async (tx) => {
      await tx.update(taxSellers).set({ restUntil: null, failedTries: 0 }).where(eq(taxSellers.id, seller.id));
      await tx.delete(taxLines).where(eq(taxLines.sellerId, seller.id));
      await tx.insert(taxLines).values(PACKAGES.filter((p) => !p.late).map((p) => ({ sellerId: seller.id, lineKey: p.key, taxCode: p.code, classCode: '83110000', confirmedBy: 'Practice' })));
    });

    const roll = dice(7);
    const seen = { lost: 0, silent: 0, refusedWhileOff: 0, doubled: 0 };
    this.kra.faults.set(runId, (sale, now): PracticeFault => {
      const h = hourOf(now);
      if (h >= OFF_FROM && h < OFF_TO) {
        seen.refusedWhileOff++;
        return 'down';
      }
      if (!sale) return 'none';
      const r = roll();
      if (r < 0.06) {
        seen.lost++;
        return 'lost_reply';
      }
      if (r < 0.1) {
        seen.silent++;
        return 'silent';
      }
      return 'none';
    });

    let next = 0;
    for (let now = new Date(base); hourOf(now) <= ALL_HOURS; now = new Date(now.getTime() + (hourOf(now) < SALES_HOURS + 1 ? 15 : 30) * MINUTE)) {
      const batch: TaxEvent[] = [];
      while (next < events.length && events[next].soldAt <= now) batch.push(events[next++]);
      if (batch.length) {
        // The payment company tells some payments twice, here at the same moment.
        const again = batch.filter((_, i) => i % 3 === 0);
        seen.doubled += again.length;
        await Promise.all([this.planner.add(seller, 'practice', batch), this.planner.add(seller, 'practice', again)]);
      }
      if (Math.abs(hourOf(now) - 40) < 0.01) {
        await this.db.asSystem((tx) => tx.insert(taxLines).values(PACKAGES.filter((p) => p.late).map((p) => ({ sellerId: seller.id, lineKey: p.key, taxCode: p.code, classCode: '83110000', confirmedBy: 'Practice' }))));
        await this.planner.recode(seller, now);
      }
      // Two servers at once, as during a release.
      await Promise.all([this.sender.deliver(seller.id, now, { runId }), this.sender.deliver(seller.id, now, { runId })]);
    }
    return this.judge(runId, cases, seen);
  }

  private async judge(runId: string, cases: Case[], seen: { lost: number; silent: number; refusedWhileOff: number; doubled: number }): Promise<PracticeCheck[]> {
    const { ours, theirs } = await this.db.asSystem(async (tx) => ({
      ours: await tx.select().from(taxDocuments).where(eq(taxDocuments.runId, runId)),
      theirs: await tx.select().from(taxPracticeReceipts).where(eq(taxPracticeReceipts.runId, runId)),
    }));
    const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
    const kes = (c: number) => `KES ${(c / 100).toLocaleString('en-KE')}`;
    const want = { invoices: sum(cases.map((c) => c.invoices)), notes: sum(cases.map((c) => c.creditNotes)), paid: sum(cases.map((c) => c.paidCents)), credited: sum(cases.map((c) => c.creditedCents)) };
    const books = (kind: 'invoice' | 'credit_note') => theirs.filter((r) => r.kind === kind);
    const wantTax = sum(cases.flatMap((c) => c.events.map((e) => (e.kind === 'invoice' ? 1 : -1) * taxInside(e.amountCents, PACKAGES.find((p) => p.key === e.lineKey)!.code))));
    const gotTax = sum(theirs.map((r) => (r.kind === 'invoice' ? r.taxCents : -r.taxCents)));
    const keys = new Set(ours.map((d) => d.sourceKey));
    const byId = new Map(ours.map((d) => [d.id, d]));
    const notes = ours.filter((d) => d.kind === 'credit_note');
    const count = (k: string) => cases.filter((c) => c.kind === k).length;
    const wrongDay = ours.filter((d) => theirs.find((r) => r.reference === d.number)?.saleDate !== kenyaDay(d.soldAt)).length;
    const check = (key: string, label: string, ok: boolean, detail: string): PracticeCheck => ({ key, label, ok, detail });
    return [
      check('one_each', 'Every payment has exactly one invoice', books('invoice').length === want.invoices && keys.size === ours.length, `${want.invoices} payments, ${books('invoice').length} invoices in the made-up KRA`),
      check('accepted', 'Nothing is left behind', ours.every((d) => d.status === 'accepted'), `${ours.filter((d) => d.status === 'accepted').length} of ${ours.length} documents accepted`),
      check('money', 'The invoices add up to the money received', sum(books('invoice').map((r) => r.amountCents)) === want.paid, `${kes(want.paid)} received, ${kes(sum(books('invoice').map((r) => r.amountCents)))} invoiced`),
      check('tax', `The tax is right (${Object.entries(TAX_RATES).filter(([, r]) => r).map(([c, r]) => `${c} ${r}%`).join(', ')}, others 0%)`, gotTax === wantTax, `${kes(wantTax)} expected, ${kes(gotTax)} found`),
      check('refunds', 'Every refund has one credit note for the right amount', books('credit_note').length === want.notes && sum(books('credit_note').map((r) => r.amountCents)) === want.credited, `${count('refund')} full and ${count('part_refund')} part refunds, ${kes(want.credited)}`),
      check('order', 'No credit note went out before its invoice', notes.every((n) => byId.get(n.originalId!)!.acceptedAt! <= n.acceptedAt!), `${notes.length} checked`),
      check('parts', 'Bills paid in parts have one invoice for each part', count('parts') > 0 && cases.filter((c) => c.kind === 'parts').every((c) => c.events.every((e) => keys.has(e.sourceKey))), `${count('parts')} bills in two parts`),
      check('doubles', 'Payments told twice got one invoice', seen.doubled > 0 && books('invoice').length === want.invoices, `${seen.doubled} told twice`),
      check('lost', 'Lost and missing answers made no second invoice', seen.lost > 0 && seen.silent > 0 && theirs.length === want.invoices + want.notes, `${seen.lost} answers lost, ${seen.silent} messages never arrived`),
      check('outage', 'A full day without the provider lost nothing', seen.refusedWhileOff > 0 && ours.some((d) => d.tries > 1), `Off for ${OFF_TO - OFF_FROM} hours, asked ${seen.refusedWhileOff} times, then caught up`),
      check('day', 'Sales at night carry the right day', wrongDay === 0, wrongDay ? `${wrongDay} on a wrong day` : 'All on the Kenyan day of the payment'),
      check('no_code', 'A package without a tax code waited for one', ours.filter((d) => d.lineKey === 'practice:new').every((d) => d.taxCode === 'B'), `${ours.filter((d) => d.lineKey === 'practice:new').length} waited, then went out`),
    ];
  }
}
