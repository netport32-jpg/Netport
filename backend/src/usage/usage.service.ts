import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { notFound, unprocessable } from '../common/errors';
import { notHeld } from '../common/legal-hold';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { customerCredits, customers, customerUsageMonthly, invoices, nasDevices, payments, plans, radiusSessions, sites, subscriptions, tenantBranding, tenants, type CreditKind } from '../database/schema';
import { incomeAmount, paymentHolder } from '../payments/income';
import { disconnectReason } from './disconnect-reasons';
import { renderReceiptPdf, renderStatementPdf, type StatementData } from './documents';

/** A session is "live" while accounting keeps arriving (interim updates every few minutes). */
const LIVE_WINDOW = sql`interval '15 minutes'`;
const TZ = 'Africa/Nairobi';
const STATEMENT_MAX_DAYS = 366;
const STATEMENT_MAX_SESSIONS = 20_000;

export type UsageGranularity = 'day' | 'week' | 'month';
const SPAN: Record<UsageGranularity, { count: number; unit: string }> = {
  day: { count: 30, unit: '1 day' },
  week: { count: 12, unit: '1 week' },
  month: { count: 12, unit: '1 month' },
};

export interface SessionDto {
  id: string;
  startedAt: string;
  endedAt: string | null;
  live: boolean;
  durationSeconds: number;
  downloadBytes: number;
  uploadBytes: number;
  device: string | null;
  ip: string | null;
  router: string;
  site: string | null;
  disconnectReason: string | null;
}

type SessionRow = {
  id: string;
  startedAt: Date;
  updatedAt: Date;
  stoppedAt: Date | null;
  sessionSeconds: number;
  inputBytes: number;
  outputBytes: number;
  mac: string | null;
  ip: string | null;
  terminateCause: string | null;
  router: string;
  site: string | null;
  live: boolean;
};

function toSessionDto(r: SessionRow): SessionDto {
  const duration = r.stoppedAt ? r.sessionSeconds : Math.max(r.sessionSeconds, Math.round((Date.now() - r.startedAt.getTime()) / 1000));
  return {
    id: r.id,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.stoppedAt?.toISOString() ?? null,
    live: r.live,
    durationSeconds: duration,
    // NAS perspective: input = from the subscriber (upload), output = to the subscriber (download).
    downloadBytes: r.outputBytes,
    uploadBytes: r.inputBytes,
    device: r.mac,
    ip: r.ip,
    router: r.router,
    site: r.site,
    disconnectReason: disconnectReason(r.terminateCause, !!r.stoppedAt),
  };
}

/** Subscriber sessions, usage and statements from RADIUS accounting (§20). */
@Injectable()
export class UsageService {
  private readonly logger = new Logger(UsageService.name);

  constructor(private readonly db: DatabaseService) {}

  private sessionColumns() {
    return {
      id: radiusSessions.id,
      startedAt: radiusSessions.startedAt,
      updatedAt: radiusSessions.updatedAt,
      stoppedAt: radiusSessions.stoppedAt,
      sessionSeconds: radiusSessions.sessionSeconds,
      inputBytes: radiusSessions.inputBytes,
      outputBytes: radiusSessions.outputBytes,
      mac: radiusSessions.callingStationId,
      ip: radiusSessions.framedIp,
      terminateCause: radiusSessions.terminateCause,
      router: nasDevices.name,
      site: sites.name,
      live: sql<boolean>`${radiusSessions.stoppedAt} is null and ${radiusSessions.updatedAt} > now() - ${LIVE_WINDOW}`,
    };
  }

  /** 404 for an id outside this ISP (RLS hides the row) instead of an empty 200. */
  private async assertCustomer(tx: Tx, customerId: string) {
    const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
    if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
  }

  sessions(tenantId: string, customerId: string, q: PageQuery & { from?: Date; to?: Date }) {
    return this.db.withTenant(tenantId, async (tx) => {
      await this.assertCustomer(tx, customerId);
      const where = and(
        eq(radiusSessions.customerId, customerId),
        q.from ? gte(radiusSessions.startedAt, q.from) : undefined,
        q.to ? lt(radiusSessions.startedAt, q.to) : undefined,
      );
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(radiusSessions).where(where);
      const rows = await tx
        .select(this.sessionColumns())
        .from(radiusSessions)
        .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
        .leftJoin(sites, eq(sites.id, nasDevices.siteId))
        .where(where)
        .orderBy(desc(radiusSessions.startedAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(rows.map(toSessionDto), total, q);
    });
  }

  /** "Live now": open sessions and the speed profile they run on. */
  live(tenantId: string, customerId: string) {
    return this.db.withTenant(tenantId, (tx) => this.liveIn(tx, customerId));
  }

  async liveIn(tx: Tx, customerId: string) {
    const rows = await tx
      .select(this.sessionColumns())
      .from(radiusSessions)
      .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
      .leftJoin(sites, eq(sites.id, nasDevices.siteId))
      .where(and(eq(radiusSessions.customerId, customerId), isNull(radiusSessions.stoppedAt), sql`${radiusSessions.updatedAt} > now() - ${LIVE_WINDOW}`))
      .orderBy(asc(radiusSessions.startedAt));
    const [plan] = await tx
      .select({ name: plans.name, downMbps: plans.speedMbps, upMbps: plans.uploadMbps, status: subscriptions.status })
      .from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(eq(subscriptions.customerId, customerId));
    return {
      online: rows.length > 0,
      sessions: rows.map(toSessionDto),
      profile: plan ? { plan: plan.name, downMbps: plan.downMbps, upMbps: plan.upMbps ?? plan.downMbps, status: plan.status } : null,
    };
  }

  /** Most recent finished session (diagnostics: when and why the line last dropped). */
  async lastEnded(tx: Tx, customerId: string): Promise<SessionDto | null> {
    const [row] = await tx
      .select(this.sessionColumns())
      .from(radiusSessions)
      .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
      .leftJoin(sites, eq(sites.id, nasDevices.siteId))
      .where(and(eq(radiusSessions.customerId, customerId), sql`${radiusSessions.stoppedAt} is not null`))
      .orderBy(desc(radiusSessions.stoppedAt))
      .limit(1);
    return row ? toSessionDto(row) : null;
  }

  /**
   * Data per day/week/month, busiest hours and devices. Bytes count toward the bucket the
   * session started in (accounting has no per-hour split), so long sessions are approximate.
   */
  chart(tenantId: string, customerId: string, granularity: UsageGranularity) {
    const span = SPAN[granularity];
    const unit = sql.raw(`'${span.unit}'`); // security-check: day, week or month only
    const trunc = sql.raw(`'${granularity}'`);
    return this.db.withTenant(tenantId, async (tx) => {
      await this.assertCustomer(tx, customerId);
      const bucketRows = await tx.execute<{ bucket: string; download: string; upload: string; seconds: string }>(sql`
        with b as (
          select generate_series(
            date_trunc(${trunc}, now() at time zone ${TZ}) - (${span.count - 1}) * interval ${unit},
            date_trunc(${trunc}, now() at time zone ${TZ}),
            interval ${unit}
          ) as bucket
        ), s as (
          select date_trunc(${trunc}, started_at at time zone ${TZ}) as bucket,
                 sum(output_bytes) as download, sum(input_bytes) as upload, sum(session_seconds) as seconds
          from radius_sessions
          where customer_id = ${customerId}
            and started_at >= (date_trunc(${trunc}, now() at time zone ${TZ}) - (${span.count - 1}) * interval ${unit}) at time zone ${TZ}
          group by 1
        )
        select to_char(b.bucket, 'YYYY-MM-DD') as bucket,
               coalesce(s.download, 0)::text as download, coalesce(s.upload, 0)::text as upload, coalesce(s.seconds, 0)::text as seconds
        from b left join s on s.bucket = b.bucket
        order by b.bucket`);
      const buckets = bucketRows.rows.map((r) => ({ start: r.bucket, downloadBytes: Number(r.download), uploadBytes: Number(r.upload), seconds: Number(r.seconds) }));
      if (granularity === 'month') {
        // Months whose raw sessions were already rolled up (retention).
        const rolled = await tx
          .select()
          .from(customerUsageMonthly)
          .where(and(eq(customerUsageMonthly.customerId, customerId), gte(customerUsageMonthly.month, buckets[0].start)));
        for (const r of rolled) {
          const b = buckets.find((x) => x.start === r.month);
          if (b) {
            b.downloadBytes += r.downloadBytes;
            b.uploadBytes += r.uploadBytes;
            b.seconds += r.seconds;
          }
        }
      }
      const hours = await tx.execute<{ hour: number; bytes: string }>(sql`
        select extract(hour from started_at at time zone ${TZ})::int as hour, sum(output_bytes + input_bytes)::text as bytes
        from radius_sessions
        where customer_id = ${customerId} and started_at > now() - interval '30 days'
        group by 1 order by 2 desc limit 5`);
      const devices = await tx.execute<{ mac: string; bytes: string; sessions: number; last_seen: Date }>(sql`
        select calling_station_id as mac, sum(output_bytes + input_bytes)::text as bytes, count(*)::int as sessions, max(updated_at) as last_seen
        from radius_sessions
        where customer_id = ${customerId} and calling_station_id is not null and started_at > now() - interval '30 days'
        group by 1 order by sum(output_bytes + input_bytes) desc limit 10`);
      return {
        granularity,
        approximate: true,
        buckets,
        topHours: hours.rows.map((h) => ({ hour: h.hour, bytes: Number(h.bytes) })),
        devices: devices.rows.map((d) => ({ device: d.mac, bytes: Number(d.bytes), sessions: d.sessions, lastSeen: new Date(d.last_seen).toISOString() })),
      };
    });
  }

  // ---------------------------------------------------------------- documents

  private async header(tx: Tx, tenantId: string) {
    const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
    const [b] = await tx.select().from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId));
    return {
      ispName: b?.appName || t?.name || 'Your ISP',
      color: b?.primaryColor || '#1747C9',
      supportPhone: b?.supportPhone || null,
      supportEmail: b?.supportEmail || null,
    };
  }

  private assertPeriod(from: Date, to: Date) {
    if (!(from < to)) throw unprocessable('PERIOD_INVALID', 'The start date must be before the end date');
    if (to.getTime() - from.getTime() > STATEMENT_MAX_DAYS * 86_400_000) throw unprocessable('PERIOD_TOO_LONG', 'Choose a period of at most one year');
  }

  private statementData(tenantId: string, customerId: string, from: Date, to: Date): Promise<StatementData> {
    this.assertPeriod(from, to);
    return this.db.withTenant(tenantId, async (tx) => {
      const [c] = await tx
        .select({ name: customers.fullName, account: customers.accountNumber, deletedAt: customers.deletedAt })
        .from(customers)
        .where(eq(customers.id, customerId));
      if (!c || c.deletedAt) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const sessionRows = await tx
        .select(this.sessionColumns())
        .from(radiusSessions)
        .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
        .leftJoin(sites, eq(sites.id, nasDevices.siteId))
        .where(and(eq(radiusSessions.customerId, customerId), gte(radiusSessions.startedAt, from), lt(radiusSessions.startedAt, to)))
        .orderBy(asc(radiusSessions.startedAt))
        .limit(STATEMENT_MAX_SESSIONS);
      const pay = await tx
        .select({ p: payments, kept: sql<number>`${incomeAmount('payments')}::int` })
        .from(payments)
        .where(
          and(
            // Also the ones staff moved here, and not the ones moved away.
            sql`(${payments.customerId} = ${customerId} or ${payments.id} in (select d.payment_id from payment_decisions d where d.to_customer_id = ${customerId}))`,
            sql`${paymentHolder('payments')} = ${customerId}`,
            inArray(payments.status, ['success', 'reversed']),
            sql`not coalesce(${payments.raw} ? 'duplicateOf', false)`,
            gte(sql`coalesce(${payments.paidAt}, ${payments.createdAt})`, from),
            lt(sql`coalesce(${payments.paidAt}, ${payments.createdAt})`, to),
          ),
        )
        .orderBy(asc(sql`coalesce(${payments.paidAt}, ${payments.createdAt})`));
      // Everything that changed the account: money in, packages paid, refunds, credit. It adds up to the balance.
      const [[before], lines] = [
        await tx.select({ n: sql<number>`coalesce(sum(${customerCredits.amount}), 0)::int` }).from(customerCredits).where(and(eq(customerCredits.customerId, customerId), lt(customerCredits.createdAt, from))),
        await tx
          .select({ at: customerCredits.createdAt, amount: customerCredits.amount, kind: customerCredits.kind, invoice: invoices.number, what: invoices.description, code: payments.providerReceipt, holder: sql<string | null>`${paymentHolder('payments')}` })
          .from(customerCredits)
          .leftJoin(invoices, eq(invoices.id, customerCredits.invoiceId))
          .leftJoin(payments, eq(payments.id, customerCredits.paymentId))
          .where(and(eq(customerCredits.customerId, customerId), gte(customerCredits.createdAt, from), lt(customerCredits.createdAt, to)))
          // A payment and the package it paid for are saved at the same moment: money in comes first.
          .orderBy(asc(customerCredits.createdAt), desc(customerCredits.amount), asc(customerCredits.id)),
      ];
      let balance = before.n;
      return {
        ...(await this.header(tx, tenantId)),
        openingBalance: before.n,
        account: lines.map((l) => ({ at: l.at.toISOString(), what: accountLine(l, customerId), amount: l.amount, balance: (balance += l.amount) })),
        customerName: c.name,
        accountNumber: c.account,
        from,
        to,
        sessions: sessionRows.map(toSessionDto),
        payments: pay.map(({ p, kept }) => {
          const received = p.amountReceived ?? p.amount;
          const refunded = p.status === 'success' ? received - kept : 0;
          return {
            at: (p.paidAt ?? p.createdAt).toISOString(),
            amount: received - refunded,
            method: paymentMethodLabel(p.provider, p.method) + (refunded ? ` (KES ${refunded} refunded)` : ''),
            reference: p.providerReceipt ?? p.id.slice(0, 8).toUpperCase(),
            status: p.status,
          };
        }),
        truncated: sessionRows.length === STATEMENT_MAX_SESSIONS,
      };
    });
  }

  async statementCsv(tenantId: string, customerId: string, from: Date, to: Date): Promise<string> {
    const d = await this.statementData(tenantId, customerId, from, to);
    const rows: (string | number)[][] = [
      ['Type', 'Start / Paid at', 'End', 'Duration (s)', 'Download (bytes)', 'Upload (bytes)', 'Device', 'Router', 'Site', 'Ended because', 'Amount (KES)', 'Method', 'Reference', 'Status'],
    ];
    for (const s of d.sessions) {
      rows.push(['session', s.startedAt, s.endedAt ?? '', s.durationSeconds, s.downloadBytes, s.uploadBytes, s.device ?? '', s.router, s.site ?? '', s.disconnectReason ?? (s.live ? 'Still connected' : ''), '', '', '', '']);
    }
    for (const p of d.payments) rows.push(['payment', p.at, '', '', '', '', '', '', '', '', p.amount, p.method, p.reference, p.status]);
    // What changed the balance, with the balance after it in the last column.
    rows[0].push('Balance after (KES)');
    rows.push(['opening balance', d.from.toISOString(), '', '', '', '', '', '', '', '', '', '', '', '', d.openingBalance]);
    for (const l of d.account) rows.push(['account', l.at, '', '', '', '', '', '', '', '', l.amount, l.what, '', '', l.balance]);
    return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  async statementPdf(tenantId: string, customerId: string, from: Date, to: Date): Promise<Buffer> {
    return renderStatementPdf(await this.statementData(tenantId, customerId, from, to));
  }

  /** Branded receipt for a successful payment; `customerId` restricts it to its owner. */
  receiptPdf(tenantId: string, paymentId: string, customerId?: string): Promise<Buffer> {
    return this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx
        .select({ p: payments, name: customers.fullName, account: customers.accountNumber })
        .from(payments)
        .leftJoin(customers, sql`${customers.id} = ${paymentHolder('payments')}`)
        .where(and(eq(payments.id, paymentId), customerId ? sql`${paymentHolder('payments')} = ${customerId}` : undefined));
      if (!row || !['success', 'reversed'].includes(row.p.status)) throw notFound('Receipt', 'RECEIPT_NOT_FOUND');
      return renderReceiptPdf({
        ...(await this.header(tx, tenantId)),
        customerName: row.name ?? row.p.payerName ?? 'Customer',
        accountNumber: row.account ?? row.p.accountReference ?? '',
        amount: row.p.amountReceived ?? row.p.amount,
        paidAt: row.p.paidAt ?? row.p.createdAt,
        method: paymentMethodLabel(row.p.provider, row.p.method),
        reference: row.p.providerReceipt ?? row.p.id.slice(0, 8).toUpperCase(),
        receiptNo: row.p.id.slice(0, 8).toUpperCase(),
        description: row.p.description,
        phone: row.p.phone,
        reversed: row.p.status === 'reversed',
      });
    });
  }

  // ---------------------------------------------------------------- retention

  /**
   * Rolls finished sessions older than the retention window into monthly totals and deletes
   * them, in one transaction per batch: a crash never double-counts or loses usage.
   */
  async rollupAndPurge(batch = 5000): Promise<number> {
    let total = 0;
    for (;;) {
      const moved = await this.db.asMaintenance(async (tx) => {
        const res = await tx.execute<{ n: number }>(sql`
          with old as (
            select id from radius_sessions
            where stopped_at is not null and customer_id is not null
              and stopped_at < now() - make_interval(months => ${env.USAGE_SESSION_RETENTION_MONTHS})
              and ${notHeld(sql.raw('radius_sessions.tenant_id'), sql.raw('radius_sessions.customer_id'))}
            order by stopped_at
            limit ${batch}
            for update skip locked
          ), gone as (
            delete from radius_sessions r using old where r.id = old.id
            returning r.tenant_id, r.customer_id, r.started_at, r.session_seconds, r.output_bytes, r.input_bytes
          ), agg as (
            insert into customer_usage_monthly (tenant_id, customer_id, month, sessions, seconds, download_bytes, upload_bytes)
            select tenant_id, customer_id, date_trunc('month', started_at at time zone ${TZ})::date, count(*), sum(session_seconds), sum(output_bytes), sum(input_bytes)
            from gone group by 1, 2, 3
            on conflict (tenant_id, customer_id, month) do update set
              sessions = customer_usage_monthly.sessions + excluded.sessions,
              seconds = customer_usage_monthly.seconds + excluded.seconds,
              download_bytes = customer_usage_monthly.download_bytes + excluded.download_bytes,
              upload_bytes = customer_usage_monthly.upload_bytes + excluded.upload_bytes
            returning 1
          )
          select (select count(*) from gone)::int as n`);
        return res.rows[0]?.n ?? 0;
      });
      total += moved;
      if (moved < batch) break;
    }
    if (total) this.logger.log({ sessions: total }, 'Rolled up old sessions');
    return total;
  }
}

export function paymentMethodLabel(provider: string, method: string): string {
  if (provider === 'mpesa') return method === 'stk' ? 'M-Pesa (prompt)' : 'M-Pesa';
  if (provider === 'paystack') return 'Card / M-Pesa (Paystack)';
  if (provider === 'bank') return 'Bank transfer';
  if (provider === 'voucher') return 'Voucher';
  if (provider === 'credit') return 'Account credit';
  return 'Cash / manual';
}

/** One change of the account in the customer's words. Staff notes are left out: they are internal. */
function accountLine(l: { amount: number; kind: CreditKind; invoice: string | null; what: string | null; code: string | null; holder: string | null }, customerId: string): string {
  // Staff moved it: it is somebody else's payment, so its code is not for this customer to see.
  if (l.code && l.holder !== customerId && (l.kind === 'payment' || l.kind === 'reversal')) return 'Payment moved: recorded on this account by mistake';
  const named = (text: string, name: string | null) => (name ? `${text} ${name}` : text);
  switch (l.kind) {
    case 'payment':
      return named('Payment', l.code);
    case 'invoice_settlement':
      return [l.what ?? 'Package', l.invoice].filter(Boolean).join(', ');
    case 'reversal':
      return named('Refund of payment', l.code);
    case 'transfer':
      return l.amount > 0 ? 'Payment moved to this account' : 'Payment moved: recorded on this account by mistake';
    case 'referral_reward':
      return 'Reward for inviting a friend';
    case 'compensation':
      return 'Credit for an outage';
    default:
      return l.amount > 0 ? 'Credit added by your provider' : 'Correction by your provider';
  }
}

function csvCell(v: string | number): string {
  const s = String(v);
  // Formula-injection guard for spreadsheet apps.
  const safe = /^[=+\-@\t\r]/.test(s) && typeof v === 'string' ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
