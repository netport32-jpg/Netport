import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { scrubText } from '../common/scrub';
import { taxDayChecks, type TaxDifference } from '../database/schema';
import { notDemo } from '../platform/demo';
import { TaxAccess } from './tax-access.service';
import { needsInvoice, PAID_CENTS, PAYMENT_PACKAGE, TaxPlanner, type Seller } from './tax-planner.service';
import type { TaxListed } from './tax-provider';
import { TaxSender } from './tax-sender.service';
import { addDays, kenyaDay, kenyaMidnight } from './tax-rules';

const LOOK_BACK = 35;
/** Always done again: late answers and refunds change them. */
const FRESH_DAYS = 3;
const SHOWN = 20;

interface Totals {
  payments: number;
  paid: string;
  no_invoice: number;
  amount: string[] | null;
  invoices: number;
  invoiced: string;
  credit_notes: number;
  credited: string;
  open: string[] | null;
  refused: string[] | null;
  no_credit_note: number;
}

/** Each night: money that came in against what KRA has, day by day, and every difference by name. */
@Injectable()
export class TaxDays {
  private readonly logger = new Logger(TaxDays.name);

  constructor(
    private readonly planner: TaxPlanner,
    private readonly sender: TaxSender,
    private readonly access: TaxAccess,
  ) {}

  async run(now = new Date()): Promise<{ days: number; withDifferences: number }> {
    const out = { days: 0, withDifferences: 0 };
    for (const s of await this.access.openSellers()) {
      if (!s.startDate) continue;
      try {
        await this.planner.plan(s, { all: true });
        const yesterday = addDays(kenyaDay(now), -1);
        const from = [s.startDate, addDays(yesterday, 1 - LOOK_BACK)].sort().at(-1)!;
        const clean = new Set(
          (await this.planner.scope(s, (tx) => tx.select({ day: taxDayChecks.day }).from(taxDayChecks).where(and(eq(taxDayChecks.sellerId, s.id), sql`${taxDayChecks.differences} = '[]'::jsonb`)))).map((r) => r.day),
        );
        for (let day = from; day <= yesterday; day = addDays(day, 1)) {
          if (clean.has(day) && day <= addDays(yesterday, -FRESH_DAYS)) continue;
          const differences = await this.check(s, day, now);
          out.days++;
          if (differences.length) out.withDifferences++;
        }
      } catch (err) {
        this.logger.error({ sellerId: s.id, tenantId: s.tenantId, err: scrubText((err as Error).message) }, 'The nightly tax comparison failed');
      }
    }
    return out;
  }

  /** Full days in a row without a difference, up to yesterday. Days before the first real invoice do not count. */
  async cleanDays(s: Seller, now = new Date()): Promise<number> {
    if (!s.firstLiveAt) return 0;
    const rows = await this.planner.scope(s, (tx) => tx.select().from(taxDayChecks).where(eq(taxDayChecks.sellerId, s.id)).orderBy(desc(taxDayChecks.day)).limit(LOOK_BACK));
    let n = 0;
    let expected = addDays(kenyaDay(now), -1);
    const first = kenyaDay(s.firstLiveAt);
    for (const r of rows) {
      if (r.day !== expected || r.day < first || r.differences.length) break;
      n++;
      expected = addDays(expected, -1);
    }
    return n;
  }

  async check(s: Seller, day: string, now = new Date()): Promise<TaxDifference[]> {
    const from = kenyaMidnight(day);
    const to = kenyaMidnight(addDays(day, 1));
    const money =
      s.kind === 'isp'
        ? sql`select 'payment:' || p.id as source, ${PAID_CENTS}::bigint as cents from payments p ${PAYMENT_PACKAGE}
            where p.tenant_id = ${s.tenantId} and ${needsInvoice(s)} and coalesce(p.paid_at, p.credited_at) >= ${from} and coalesce(p.paid_at, p.credited_at) < ${to}`
        : sql`select 'platform:' || p.id as source, p.amount_kes::bigint * 100 as cents from platform_payments p join tenants t on t.id = p.tenant_id
            where p.status = 'success' and p.amount_kes > 0 and ${notDemo()} and coalesce(p.paid_at, p.updated_at) >= ${from} and coalesce(p.paid_at, p.updated_at) < ${to}`;
    const t = await this.planner.scope(s, async (tx) => {
      const r = (await tx.execute(sql`
        with money as (${money}),
          docs as (select * from tax_documents where seller_id = ${s.id} and environment = 'live'),
          today as (select * from docs where sold_at >= ${from} and sold_at < ${to})
        select
          (select count(*)::int from money) as payments, (select coalesce(sum(cents), 0) from money) as paid,
          (select count(*)::int from money m where not exists (select 1 from docs d where d.source_key = m.source)) as no_invoice,
          (select array_agg(d.number order by d.number) from docs d left join money m on m.source = d.source_key
            where (m.source is not null and d.amount_cents <> m.cents) or (d.amount_differs and d.sold_at >= ${from} and d.sold_at < ${to})) as amount,
          (select count(*)::int from today where kind = 'invoice' and status = 'accepted') as invoices,
          (select coalesce(sum(amount_cents), 0) from today where kind = 'invoice' and status = 'accepted') as invoiced,
          (select count(*)::int from today where kind = 'credit_note' and status = 'accepted') as credit_notes,
          (select coalesce(sum(amount_cents), 0) from today where kind = 'credit_note' and status = 'accepted') as credited,
          (select array_agg(number order by number) from today where status not in ('accepted', 'refused')) as open,
          (select array_agg(number order by number) from today where status = 'refused') as refused,
          (select count(*)::int from reversal_requests r where r.tenant_id = ${s.tenantId} and r.status in ('approved', 'completed')
            and coalesce(r.decided_at, r.completed_at, r.created_at) >= ${from} and coalesce(r.decided_at, r.completed_at, r.created_at) < ${to}
            and exists (select 1 from docs d where d.source_key = 'payment:' || r.payment_id) and not exists (select 1 from docs d where d.source_key = 'refund:' || r.id)) as no_credit_note`)) as unknown as { rows: Totals[] };
      return r.rows[0];
    });

    const differences: TaxDifference[] = [];
    const add = (key: TaxDifference['key'], numbers: string[] | null, n = numbers?.length ?? 0) => {
      if (n) differences.push({ key, count: n, numbers: (numbers ?? []).slice(0, SHOWN) });
    };
    add('no_invoice', null, t.no_invoice);
    add('not_accepted', t.open);
    add('refused', t.refused);
    add('amount', t.amount);
    add('no_credit_note', null, t.no_credit_note);
    const theirs = await this.atProvider(s, day, now);
    if (theirs) await this.compare(s, from, to, theirs, add);

    const row = {
      payments: t.payments,
      invoices: t.invoices,
      creditNotes: t.credit_notes,
      paidCents: Number(t.paid),
      invoicedCents: Number(t.invoiced),
      creditedCents: Number(t.credited),
      withProvider: !!theirs,
      differences,
      checkedAt: now,
    };
    await this.planner.scope(s, (tx) => tx.insert(taxDayChecks).values({ sellerId: s.id, tenantId: s.tenantId, day, ...row }).onConflictDoUpdate({ target: [taxDayChecks.sellerId, taxDayChecks.day], set: row }));
    return differences;
  }

  /** The provider's own list. Without an answer the day is checked against our records only, and says so. */
  private async atProvider(s: Seller, day: string, _now: Date): Promise<TaxListed[] | null> {
    if (s.environment !== 'live') return null;
    const link = this.sender.keyOf(s);
    try {
      return link && (await link.provider.list(link.key, addDays(day, -1), addDays(day, 2)));
    } catch {
      return null;
    }
  }

  private async compare(s: Seller, from: Date, to: Date, theirs: TaxListed[], add: (key: TaxDifference['key'], numbers: string[]) => void) {
    const at = new Map(theirs.map((x) => [x.number, x]));
    const numbers = [...at.keys()].filter((x) => x.startsWith(`${s.numberPrefix}-`));
    const { handed, known } = await this.planner.scope(s, async (tx) => ({
      // Handed over on this day, whatever day the sale was: that is what the provider's list goes by.
      handed: ((await tx.execute(sql`select number from tax_documents where seller_id = ${s.id} and environment = 'live' and status = 'accepted' and not by_hand and kind = 'invoice' and first_sent_at >= ${from} and first_sent_at < ${to}`)) as unknown as { rows: { number: string }[] }).rows,
      known: new Set(
        numbers.length
          ? ((await tx.execute(sql`select number from tax_documents where seller_id = ${s.id} and number in (${sql.join(numbers.map((x) => sql`${x}`), sql`, `)})`)) as unknown as { rows: { number: string }[] }).rows.map((r) => r.number)
          : [],
      ),
    }));
    add('missing_at_provider', handed.map((r) => r.number).filter((x) => !at.has(x)));
    add('unknown_at_provider', numbers.filter((x) => !known.has(x)));
  }
}
