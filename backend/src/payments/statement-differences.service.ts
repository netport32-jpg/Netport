import { Injectable } from '@nestjs/common';
import { eq, sql, type SQL } from 'drizzle-orm';
import { notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { statementImports } from '../database/schema';

/** NetPort can note a payment some minutes before or after M-Pesa does, so the edges of the file are left out. */
const EDGE_MS = 15 * 60_000;
const LIST = 200;

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** Where a statement and NetPort do not agree. Reads what is true now, so fixed differences disappear. */
@Injectable()
export class StatementDifferencesService {
  constructor(private readonly db: DatabaseService) {}

  forImport(id: string) {
    return this.db.tx(async (tx) => {
      const [i] = await tx.select().from(statementImports).where(eq(statementImports.id, id));
      if (!i) throw notFound('Statement', 'STATEMENT_NOT_FOUND');
      const rows = async (q: SQL) => (await tx.execute(q)).rows as Row[];

      const from = i.periodFrom ?? null;
      const to = i.periodTo ?? null;
      // A payment that names no account may belong to any of them.
      const sameAccount = i.collectionAccountId ? sql`(p.collection_account_id is null or p.collection_account_id = ${i.collectionAccountId})` : sql`true`;
      const inFile = sql`exists (select 1 from statement_import_lines l where l.import_id = ${id} and l.code = p.provider_receipt)`;

      const missing =
        from && to
          ? await rows(sql`
              select p.id, p.provider_receipt as code, coalesce(p.amount_received_cents, p.amount_received * 100, p.amount * 100)::float8 / 100 as amount, p.paid_at, p.method,
                     c.id as customer_id, c.full_name as name, c.account_number, count(*) over ()::int as total
                from payments p left join customers c on c.id = p.customer_id
               where p.provider = ${i.provider} and p.status = 'success' and p.credited_at is not null
                 and p.paid_at > ${new Date(from.getTime() + EDGE_MS)} and p.paid_at < ${new Date(to.getTime() - EDGE_MS)}
                 and ${sameAccount} and not ${inFile}
               order by p.paid_at limit ${LIST}`)
          : [];

      const notRecorded = await rows(sql`
        select l.line, l.code, l.amount_cents::float8 / 100 as amount, l.paid_at, l.account_ref, l.message, count(*) over ()::int as total
          from statement_import_lines l
         where l.import_id = ${id} and not exists (select 1 from payments p where p.provider = ${i.provider} and p.provider_receipt = l.code)
         order by l.line limit ${LIST}`);

      const amounts = await rows(sql`
        select l.line, l.code, l.amount_cents::float8 / 100 as amount, l.paid_at, p.id as payment_id, p.amount_received as recorded, c.id as customer_id, c.full_name as name, c.account_number, count(*) over ()::int as total
          from statement_import_lines l
          join payments p on p.provider = ${i.provider} and p.provider_receipt = l.code
          left join customers c on c.id = p.customer_id
         where l.import_id = ${id} and l.amount_cents / 100 <> coalesce(p.amount_received, p.amount)
         order by l.line limit ${LIST}`);

      // One day in Kenya at a time. A payment in the file counts on the file's day, so a minute around midnight is no difference.
      const day = (at: SQL) => sql`to_char(${at} at time zone 'Africa/Nairobi', 'YYYY-MM-DD')`;
      const days =
        from && to
          ? await rows(sql`
              with s as (
                select ${day(sql`l.paid_at`)} as day, sum(l.amount_cents) as cents, count(*) as n
                  from statement_import_lines l where l.import_id = ${id} and l.paid_at is not null and l.amount_cents is not null group by 1
              ), r as (
                select ${day(sql`coalesce(l.paid_at, p.paid_at)`)} as day,
                       sum(coalesce(p.amount_received_cents, coalesce(p.amount_received, p.amount) * 100)) filter (where p.status = 'success') as credited,
                       sum(coalesce(p.amount_received_cents, coalesce(p.amount_received, p.amount) * 100)) filter (where p.status = 'pending_approval') as waiting,
                       count(*) as n
                  from payments p left join statement_import_lines l on l.import_id = ${id} and l.code = p.provider_receipt
                 where p.provider = ${i.provider} and (p.status = 'success' or (p.status = 'pending_approval' and p.provider_receipt is not null))
                   and (l.id is not null or (p.paid_at between ${from} and ${to} and ${sameAccount}))
                 group by 1
              )
              select coalesce(s.day, r.day) as day, coalesce(s.cents, 0)::float8 / 100 as statement, coalesce(r.credited, 0)::float8 / 100 as credited, coalesce(r.waiting, 0)::float8 / 100 as waiting
                from s full join r on r.day = s.day
               where coalesce(s.day, r.day) is not null order by 1 limit 400`)
          : [];

      const customer = (r: Row) => (r.customer_id ? { id: r.customer_id as string, name: r.name as string, accountNumber: r.account_number as string } : null);
      const total = (list: Row[]) => (list[0]?.total as number | undefined) ?? 0;
      return {
        importId: id,
        periodFrom: iso(from),
        periodTo: iso(to),
        /** False: the file does not say which Paybill or Till it is for, so payments of every one are compared. */
        accountKnown: !!i.collectionAccountId || i.provider !== 'mpesa',
        notInStatement: {
          total: total(missing),
          rows: missing.map((r) => ({ paymentId: r.id as string, code: r.code as string | null, amount: r.amount as number, paidAt: iso(r.paid_at), method: r.method as string, customer: customer(r) })),
        },
        notInNetport: {
          total: total(notRecorded),
          rows: notRecorded.map((r) => ({ line: r.line as number, code: r.code as string | null, amount: r.amount as number | null, paidAt: iso(r.paid_at), accountRef: r.account_ref as string | null, message: r.message as string | null })),
        },
        differentAmount: {
          total: total(amounts),
          rows: amounts.map((r) => ({ line: r.line as number, code: r.code as string, amount: r.amount as number, recorded: r.recorded as number, paidAt: iso(r.paid_at), paymentId: r.payment_id as string, customer: customer(r) })),
        },
        days: days.map((r) => {
          const [statement, credited, waiting] = [r.statement as number, r.credited as number, r.waiting as number];
          return { day: r.day as string, statement, credited, waiting, difference: Math.round((credited + waiting - statement) * 100) / 100 };
        }),
      };
    });
  }
}
