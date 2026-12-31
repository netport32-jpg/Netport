import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { payments } from '../database/schema';
import { parseCsv } from '../common/csv';
import { badRequest } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { PaymentLedger, isVouched, noNotices, splitAmount } from './payment-ledger.service';
import { PaymentMatching, normalizeAccountRef, type ReportedPayment } from './payment-matching.service';

export interface StatementRow {
  receipt: string;
  /** Whole shillings; `cents` is the exact amount. */
  amount: number;
  cents: number;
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
  /** Equal to a payment credited without a code: staff decide whether it is the same one. */
  held: number;
  unmatched: number;
  skipped: number;
  errors: { line: number; message: string }[];
}

const HEADER_ALIASES: Record<Exclude<keyof StatementRow, 'cents'>, string[]> = {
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
      ...splitAmount(amount),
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
 *  - same customer and amount as a payment credited without a code → held, staff decide;
 *  - account number matches a customer → the waiting prompt, or a new payment, is credited;
 *  - otherwise → unmatched payment awaiting staff allocation.
 * Re-importing the same file is safe.
 */
@Injectable()
export class StatementImportService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly matching: PaymentMatching,
  ) {}

  async import(staff: StaffPrincipal, csv: string, provider: 'mpesa' | 'bank' = 'mpesa'): Promise<ImportSummary> {
    if (csv.length > 5_000_000) throw badRequest('STATEMENT_TOO_LARGE', 'Statement must be under 5 MB');
    const { rows, errors } = parseStatement(csv);
    const summary: ImportSummary = { rows: rows.length, created: 0, matchedClaims: 0, credited: 0, duplicates: 0, held: 0, unmatched: 0, skipped: 0, errors };
    const notices = noNotices();

    for (const row of rows) {
      if (row.cents <= 0 || (row.status && !['completed', 'success', 'successful', ''].includes(row.status))) {
        summary.skipped++;
        continue;
      }
      try {
        await this.db.tx(async (tx) => {
          const reported: ReportedPayment = { tenantId: staff.tenantId, provider, code: row.receipt, amount: row.amount, cents: row.cents, paidAt: row.paidAt };
          const refCustomer = await this.matching.customerByRef(tx, normalizeAccountRef(row.accountRef));
          const confirm = async (id: string, customerId: string) => {
            const r = await this.ledger.confirm(tx, id, {
              amountReceived: row.amount,
              amountCents: row.cents,
              receipt: row.receipt,
              customerId,
              payerName: row.payer,
              paidAt: row.paidAt ?? undefined,
              approvedById: staff.id,
              raw: { statementVerified: true, statementLine: row.line },
            });
            if (r.outcome !== 'credited') return false;
            summary.credited++;
            notices.credited.push(r);
            return true;
          };

          const existing = await this.ledger.byCode(tx, staff.tenantId, provider, row.receipt);
          if (existing) {
            if (isVouched(existing)) await this.matching.heardAgain(tx, existing, reported, refCustomer, notices);
            const claimedBy = (existing.raw as { claimedByCustomerId?: string } | null)?.claimedByCustomerId;
            const customerId = existing.customerId ?? claimedBy;
            const waiting = existing.status === 'pending_approval' && !existing.creditedAt && !existing.heldAgainstId;
            if (waiting && customerId && (await confirm(existing.id, customerId))) summary.matchedClaims++;
            else summary.duplicates++;
            return;
          }

          const claims = await this.ledger.waitingClaims(tx, staff.tenantId, provider, row.receipt);
          const claim = refCustomer ? (claims.find((c) => c.customerId === refCustomer) ?? null) : this.matching.soleClaim(claims);
          const payerId = refCustomer ?? claim?.customerId ?? null;
          const details = {
            method: 'statement' as const,
            accountReference: row.accountRef.slice(0, 40) || null,
            payerName: row.payer?.slice(0, 120) ?? null,
            submittedByType: 'staff' as const,
            submittedById: staff.id,
            raw: { statementLine: row.line },
          };

          // Whatever the ISP's setting: here a person is present to answer the question.
          const first = payerId && row.amount > 0 ? await this.matching.codelessTwin(tx, payerId, reported) : undefined;
          if (first) {
            await this.matching.hold(tx, first, reported, { ...details, description: 'Statement line, may be a repeat' });
            summary.created++;
            summary.held++;
            return;
          }
          if (claim && payerId) {
            if (await confirm(claim.id, payerId)) summary.matchedClaims++;
            return;
          }
          const prompt = payerId ? await this.matching.openPrompt(tx, payerId, reported) : undefined;
          if (prompt) {
            await confirm(prompt.id, payerId!);
            return;
          }
          if (payerId) await this.ledger.lockCustomer(tx, payerId);
          const [p] = await tx
            .insert(payments)
            .values({
              ...details,
              tenantId: staff.tenantId,
              customerId: payerId,
              provider,
              status: 'pending_approval',
              amount: row.amount,
              amountReceived: row.amount,
              amountReceivedCents: row.cents,
              providerReceipt: row.receipt,
              description: payerId ? 'Statement import' : `Unmatched statement line ${row.line}`,
              paidAt: row.paidAt,
            })
            .returning();
          summary.created++;
          await this.ledger.event(tx, p, 'statement_imported', 'pending_approval', { line: row.line });
          if (payerId) await confirm(p.id, payerId);
          else summary.unmatched++;
        });
      } catch (err) {
        summary.errors.push({ line: row.line, message: (err as Error).message.slice(0, 200) });
      }
    }
    await this.ledger.deliver(staff.tenantId, notices);
    return summary;
  }
}
