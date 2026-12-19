import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { customers, payments } from '../database/schema';
import { parseCsv } from '../common/csv';
import { badRequest } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { PaymentLedger, type ConfirmOutcome } from './payment-ledger.service';
import { normalizeAccountRef } from './mpesa/callbacks.service';

export interface StatementRow {
  receipt: string;
  amount: number;
  accountRef: string;
  paidAt: Date | null;
  payer: string | null;
  status: string;
}

export interface ImportSummary {
  rows: number;
  created: number;
  matchedClaims: number;
  credited: number;
  duplicates: number;
  unmatched: number;
  skipped: number;
  errors: { line: number; message: string }[];
}

const HEADER_ALIASES: Record<keyof Omit<StatementRow, 'status'> | 'status', string[]> = {
  receipt: ['receipt no.', 'receipt no', 'receipt', 'transaction id', 'trans id', 'transid', 'reference', 'mpesa receipt'],
  amount: ['paid in', 'amount', 'credit', 'trans amount'],
  accountRef: ['a/c no.', 'a/c no', 'account no', 'account number', 'account', 'bill ref number', 'billrefnumber', 'account reference'],
  paidAt: ['completion time', 'initiation time', 'date', 'transaction date', 'trans time', 'paid at'],
  payer: ['other party info', 'details', 'payer', 'name', 'customer name'],
  status: ['transaction status', 'status'],
};

export { parseCsv };

function parseDate(s: string): Date | null {
  const v = s.trim();
  if (!v) return null;
  // dd/mm/yyyy hh:mm(:ss) or dd-mm-yyyy — M-Pesa portal exports, East Africa Time.
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
  if (m) {
    const [, d, mo, y, h = '0', mi = '0', se = '0'] = m;
    const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}T${h.padStart(2, '0')}:${mi}:${se.padStart(2, '0')}+03:00`;
    const dt = new Date(iso);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const hasZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(v);
  const dt = new Date(hasZone ? v : `${v.replace(' ', 'T')}+03:00`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function parseStatement(csv: string): { rows: (StatementRow & { line: number })[]; errors: { line: number; message: string }[] } {
  const table = parseCsv(csv.replace(/^\uFEFF/, ''));
  // Portal exports have preamble lines before the header; find the first row with a receipt column.
  const headerIdx = table.findIndex((r) => r.some((c) => HEADER_ALIASES.receipt.includes(c.trim().toLowerCase())));
  if (headerIdx < 0) throw badRequest('STATEMENT_HEADER_NOT_FOUND', 'Could not find a "Receipt No." column in the file');
  const header = table[headerIdx].map((h) => h.trim().toLowerCase());
  const col = (k: keyof typeof HEADER_ALIASES) => header.findIndex((h) => HEADER_ALIASES[k].includes(h));
  const idx = { receipt: col('receipt'), amount: col('amount'), accountRef: col('accountRef'), paidAt: col('paidAt'), payer: col('payer'), status: col('status') };
  if (idx.amount < 0) throw badRequest('STATEMENT_HEADER_NOT_FOUND', 'Could not find a "Paid In" / "Amount" column in the file');

  const rows: (StatementRow & { line: number })[] = [];
  const errors: { line: number; message: string }[] = [];
  table.slice(headerIdx + 1).forEach((r, i) => {
    const line = headerIdx + i + 2;
    const get = (j: number) => (j >= 0 ? (r[j] ?? '').trim() : '');
    const receipt = get(idx.receipt).toUpperCase();
    const amountRaw = get(idx.amount).replace(/[,\sKES]/gi, '');
    if (!receipt) return;
    const amount = Number(amountRaw);
    if (!amountRaw || !Number.isFinite(amount)) {
      errors.push({ line, message: 'Invalid amount' });
      return;
    }
    rows.push({
      line,
      receipt,
      amount: Math.round(amount),
      accountRef: get(idx.accountRef),
      paidAt: parseDate(get(idx.paidAt)),
      payer: get(idx.payer) || null,
      status: get(idx.status).toLowerCase(),
    });
  });
  return { rows, errors };
}

/**
 * Reconciles an M-Pesa org-portal statement (or bank CSV) against recorded payments:
 *  - receipts already credited → duplicates;
 *  - receipts matching a pending customer claim → claim verified and credited;
 *  - account number matches a customer → new payment credited;
 *  - otherwise → unmatched payment awaiting staff allocation.
 * Re-importing the same file is safe.
 */
@Injectable()
export class StatementImportService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
  ) {}

  async import(staff: StaffPrincipal, csv: string, provider: 'mpesa' | 'bank' = 'mpesa'): Promise<ImportSummary> {
    if (csv.length > 5_000_000) throw badRequest('STATEMENT_TOO_LARGE', 'Statement must be under 5 MB');
    const { rows, errors } = parseStatement(csv);
    const summary: ImportSummary = { rows: rows.length, created: 0, matchedClaims: 0, credited: 0, duplicates: 0, unmatched: 0, skipped: 0, errors };
    const notices: ConfirmOutcome[] = [];

    for (const row of rows) {
      if (row.amount <= 0 || (row.status && !['completed', 'success', 'successful', ''].includes(row.status))) {
        summary.skipped++;
        continue;
      }
      try {
        await this.db.tx(async (tx) => {
          const [existing] = await tx
            .select()
            .from(payments)
            .where(and(eq(payments.tenantId, staff.tenantId), eq(payments.provider, provider), eq(payments.providerReceipt, row.receipt)))
            .for('update');
          if (existing) {
            if (existing.status === 'pending_approval' && !existing.creditedAt) {
              const claimedBy = (existing.raw as { claimedByCustomerId?: string } | null)?.claimedByCustomerId;
              const customerId = existing.customerId ?? claimedBy;
              if (customerId) {
                const r = await this.ledger.confirm(tx, existing.id, {
                  amountReceived: row.amount,
                  customerId,
                  payerName: row.payer,
                  paidAt: row.paidAt ?? undefined,
                  approvedById: staff.id,
                  raw: { statementVerified: true, statementLine: row.line },
                });
                if (r.outcome === 'credited') {
                  summary.matchedClaims++;
                  summary.credited++;
                  notices.push(r);
                  return;
                }
              }
            }
            summary.duplicates++;
            return;
          }
          const ref = normalizeAccountRef(row.accountRef);
          const [customer] = ref
            ? await tx
                .select({ id: customers.id })
                .from(customers)
                .where(and(sql`upper(${customers.accountNumber}) = ${ref}`, isNull(customers.deletedAt)))
                .limit(1)
            : [];
          const [p] = await tx
            .insert(payments)
            .values({
              tenantId: staff.tenantId,
              customerId: customer?.id ?? null,
              provider,
              method: 'statement',
              status: 'pending_approval',
              amount: row.amount,
              amountReceived: row.amount,
              providerReceipt: row.receipt,
              accountReference: row.accountRef.slice(0, 40) || null,
              payerName: row.payer?.slice(0, 120) ?? null,
              description: customer ? 'Statement import' : `Unmatched statement line ${row.line}`,
              paidAt: row.paidAt,
              submittedByType: 'staff',
              submittedById: staff.id,
              raw: { statementLine: row.line },
            })
            .returning();
          summary.created++;
          await this.ledger.event(tx, p, 'statement_imported', 'pending_approval', { line: row.line });
          if (customer) {
            const r = await this.ledger.confirm(tx, p.id, { amountReceived: row.amount, approvedById: staff.id });
            if (r.outcome === 'credited') {
              summary.credited++;
              notices.push(r);
            }
          } else {
            summary.unmatched++;
          }
        });
      } catch (err) {
        summary.errors.push({ line: row.line, message: (err as Error).message.slice(0, 200) });
      }
    }
    for (const n of notices) await this.ledger.notifyCredited(n);
    return summary;
  }
}
