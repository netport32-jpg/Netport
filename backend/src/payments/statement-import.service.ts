import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, missedPaymentChecks, payments, staffUsers, statementImportLines, statementImports, tenantCollectionAccounts, type StatementOutcome } from '../database/schema';
import { conflict, isUniqueViolation, notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { offsetOf, paged } from '../common/pagination';
import { PaymentLedger, isVouched, noNotices, type PaymentNotices, type PaymentRow } from './payment-ledger.service';
import { PaymentMatching, normalizeAccountRef, type ReportedPayment } from './payment-matching.service';
import { parseStatement, type StatementRow } from './statement-parser';

export type StatementProvider = 'mpesa' | 'bank';
export interface StatementInput {
  csv: string;
  provider: StatementProvider;
  fileName?: string;
  /** The Paybill or Till it is for, when the file does not say. */
  accountId?: string;
  /** From the preview: the same key is imported once. */
  requestKey?: string;
}

/** What a line would do, and does. The preview and the import both get it from `decide`. */
type Decision =
  | { outcome: 'recorded'; payment: PaymentRow | null; refCustomer: string | null; givesCode?: boolean }
  | { outcome: 'claim'; payment: PaymentRow; customerId: string; refCustomer: string | null }
  | { outcome: 'held'; first: PaymentRow; customerId: string | null; waiting: PaymentRow | null }
  | { outcome: 'credited'; prompt: PaymentRow | null; customerId: string }
  | { outcome: 'small'; customerId: string }
  | { outcome: 'unmatched'; customerId: null };

/** Known in bulk before a preview, so that most lines need no question of their own. Never used to credit. */
interface Known {
  /** Amounts (shillings) credited from a prompt without a code: a Till line may be that money. */
  promptAmounts: Set<number>;
  finished: Set<string>;
  codes: Set<string>;
  refs: Set<string>;
}

interface LineResult {
  outcome: StatementOutcome;
  paymentId: string | null;
  created: boolean;
  credited: boolean;
  message?: string;
}

/** The answer waits this long; a long file goes on by itself and the screen asks how far it is. */
const ANSWER_AFTER_MS = 20_000;
/** An import that has not moved for this long was cut off by a restart. */
const STALE_MS = 10 * 60_000;
const CHUNK = 50;
const PARALLEL = 5;
export const PREVIEW_ROWS = 500;

/** Lost a race with another payment message for the same code or customer: asking again gives the right answer. */
const lostRace = (err: unknown): boolean => {
  if (isUniqueViolation(err)) return true;
  for (let e = err as { code?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) if (e.code === '40P01' || e.code === '40001') return true;
  return false;
};

/** Waits for `work` for a while. It keeps running after that, and its own error handling applies. */
export async function answerSoon(work: Promise<unknown>, ms = ANSWER_AFTER_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise((r) => (timer = setTimeout(r, ms)))]);
  clearTimeout(timer);
}

const waitsForCustomer = (p: PaymentRow) => p.status === 'pending_approval' && !p.creditedAt && !p.heldAgainstId;
const cents = sql<number>`coalesce(sum(${statementImportLines.amountCents}), 0)::float8`;

/**
 * Compares an M-Pesa portal or bank statement with recorded payments:
 *  - codes already recorded change nothing;
 *  - codes a customer reported confirm that report;
 *  - same customer and amount as a payment credited without a code: held, staff decide;
 *  - an account number we know: the waiting prompt, or a new payment, is credited;
 *  - anything else waits for staff to choose the customer.
 * Importing the same file again is safe. A preview runs the same decisions and saves nothing.
 */
@Injectable()
export class StatementImportService {
  private readonly logger = new Logger(StatementImportService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly matching: PaymentMatching,
  ) {}

  // ------------------------------------------------------------------ one line

  private reported(tenantId: string, provider: StatementProvider, row: StatementRow, accountId: string | null): ReportedPayment {
    return { tenantId, provider, code: row.code, amount: row.amount, cents: row.cents, paidAt: row.paidAt, collectionAccountId: accountId ?? undefined };
  }

  /** For a preview: what `decide` would say, when the bulk answers alone are enough. */
  private atOnce(row: StatementRow, known: Known): Decision | null {
    if (known.finished.has(row.code)) return { outcome: 'recorded', payment: null, refCustomer: null };
    return known.codes.has(row.code) || known.promptAmounts.has(row.amount) || known.refs.has(normalizeAccountRef(row.accountRef)) ? null : { outcome: 'unmatched', customerId: null };
  }

  /**
   * An equal credit without a code, asked about whatever the ISP's setting: here a person is present
   * to answer. A payment already answered for is not asked about again.
   */
  private async equal(tx: Tx, customerId: string, r: ReportedPayment, existing?: PaymentRow): Promise<PaymentRow | undefined> {
    const answered = existing ? await this.matching.saidSeparate(tx, existing.id) : [];
    for (const e of await this.matching.codelessEquals(tx, customerId, { id: existing?.id, provider: r.provider, amount: r.amount, at: r.paidAt, collectionAccountId: r.collectionAccountId }, answered)) {
      const now = await this.ledger.lock(tx, e.id);
      if (now?.status === 'success' && !now.providerReceipt) return now;
    }
    return undefined;
  }

  /** Reads only. The rows it bases the answer on stay locked until the caller's transaction ends. */
  private async decide(tx: Tx, r: ReportedPayment, row: StatementRow): Promise<Decision> {
    const refCustomer = await this.matching.customerByRef(tx, normalizeAccountRef(row.accountRef));
    const existing = await this.ledger.byCode(tx, r.tenantId, r.provider, r.code);
    if (existing) {
      const customerId = existing.customerId ?? (existing.raw as { claimedByCustomerId?: string } | null)?.claimedByCustomerId;
      if (waitsForCustomer(existing) && customerId && r.amount > 0) {
        const first = await this.equal(tx, customerId, r, existing);
        if (first) return { outcome: 'held', first, customerId, waiting: existing };
        return { outcome: 'claim', payment: existing, customerId, refCustomer };
      }
      return { outcome: 'recorded', payment: existing, refCustomer };
    }
    const claims = await this.ledger.waitingClaims(tx, r.tenantId, r.provider, r.code);
    const claim = refCustomer ? (claims.find((c) => c.customerId === refCustomer) ?? null) : this.matching.soleClaim(claims);
    const customerId = refCustomer ?? claim?.customerId ?? null;
    const prompt = await this.matching.tillPrompt(tx, r, { customerId, phone: row.payer });
    if (prompt && 'one' in prompt) return { outcome: 'recorded', payment: prompt.one, refCustomer, givesCode: true };
    if (prompt) return { outcome: 'held', first: prompt.ask, customerId: prompt.customerId, waiting: null };
    if (!customerId) return { outcome: 'unmatched', customerId: null };
    if (r.amount <= 0) return { outcome: 'small', customerId };
    const first = await this.equal(tx, customerId, r);
    if (first) return { outcome: 'held', first, customerId, waiting: null };
    if (claim) return { outcome: 'claim', payment: claim, customerId, refCustomer };
    return { outcome: 'credited', prompt: (await this.matching.openPrompt(tx, customerId, r)) ?? null, customerId };
  }

  private async apply(tx: Tx, staffId: string, r: ReportedPayment, row: StatementRow, n: PaymentNotices): Promise<LineResult> {
    const d = await this.decide(tx, r, row);
    const details = {
      method: 'statement' as const,
      accountReference: row.accountRef.slice(0, 40) || null,
      payerName: row.payer?.slice(0, 120) ?? null,
      submittedByType: 'staff' as const,
      submittedById: staffId,
      raw: { statementLine: row.line },
    };
    const confirm = async (id: string, customerId: string, created: boolean, outcome: 'credited' | 'claim'): Promise<LineResult> => {
      const res = await this.ledger.confirm(tx, id, {
        amountReceived: r.amount,
        amountCents: r.cents,
        receipt: r.code,
        customerId,
        payerName: row.payer,
        paidAt: r.paidAt ?? undefined,
        approvedById: staffId,
        raw: { statementVerified: true, statementLine: row.line },
      });
      if (res.outcome !== 'credited') return { outcome: 'recorded', paymentId: res.payment.id, created, credited: false, message: 'Nothing was added again.' };
      n.credited.push(res);
      return { outcome, paymentId: res.payment.id, created, credited: true };
    };
    const create = async (customerId: string | null) => {
      if (customerId) await this.ledger.lockCustomer(tx, customerId);
      const [p] = await tx
        .insert(payments)
        .values({
          ...details,
          tenantId: r.tenantId,
          customerId,
          collectionAccountId: r.collectionAccountId,
          provider: r.provider,
          status: 'pending_approval',
          amount: r.amount,
          amountReceived: r.amount,
          amountReceivedCents: r.cents,
          providerReceipt: r.code,
          description: customerId ? 'Statement import' : `Unmatched statement line ${row.line}`,
          paidAt: r.paidAt,
        })
        .returning();
      await this.ledger.event(tx, p, 'statement_imported', 'pending_approval', { line: row.line });
      return p;
    };

    switch (d.outcome) {
      case 'recorded':
        if (d.givesCode) await this.matching.addCode(tx, d.payment!, r.code, r.cents, n);
        else if (d.payment && isVouched(d.payment)) await this.matching.heardAgain(tx, d.payment, r, d.refCustomer, n);
        return { outcome: 'recorded', paymentId: d.payment?.id ?? null, created: false, credited: false };
      case 'claim':
        return confirm(d.payment.id, d.customerId, false, 'claim');
      case 'held': {
        if (d.waiting) {
          await this.matching.holdWaiting(tx, d.waiting, d.first, d.customerId!);
          return { outcome: 'held', paymentId: d.waiting.id, created: false, credited: false };
        }
        const held = await this.matching.hold(tx, d.first, r, { ...details, customerId: d.customerId, description: 'Statement line, may be a repeat' });
        return { outcome: held ? 'held' : 'recorded', paymentId: held?.id ?? null, created: !!held, credited: false };
      }
      case 'credited':
        return d.prompt ? confirm(d.prompt.id, d.customerId, false, 'credited') : confirm((await create(d.customerId)).id, d.customerId, true, 'credited');
      case 'small':
      case 'unmatched':
        return { outcome: d.outcome, paymentId: (await create(d.customerId)).id, created: true, credited: false };
    }
  }

  // ------------------------------------------------------------------ preview

  /** The Paybill or Till of a statement: named by the person, or written at the top of the file. */
  private async account(tx: Tx, input: Pick<StatementInput, 'provider' | 'accountId'>, preamble: string[]) {
    if (input.provider !== 'mpesa') return { accounts: [], accountId: null };
    const rows = await tx
      .select({ id: tenantCollectionAccounts.id, name: tenantCollectionAccounts.displayName, shortcode: tenantCollectionAccounts.shortcode, till: tenantCollectionAccounts.tillNumber, type: tenantCollectionAccounts.type })
      .from(tenantCollectionAccounts)
      .orderBy(asc(tenantCollectionAccounts.createdAt));
    const daraja = rows.filter((a) => a.type !== 'paystack');
    if (input.accountId && !daraja.some((a) => a.id === input.accountId)) throw notFound('Collection account', 'COLLECTION_ACCOUNT_NOT_FOUND');
    const numbers = new Set(preamble.join(' ').match(/\d{5,}/g) ?? []);
    const named = daraja.filter((a) => (a.shortcode && numbers.has(a.shortcode)) || (a.till && numbers.has(a.till)));
    return {
      accounts: daraja.map((a) => ({ id: a.id, name: `${a.name} (${a.till ?? a.shortcode})` })),
      accountId: input.accountId ?? (named.length === 1 ? named[0].id : daraja.length === 1 ? daraja[0].id : null),
    };
  }

  private async lookAhead(tx: Tx, provider: StatementProvider, rows: StatementRow[]): Promise<Known> {
    const prompts = await tx
      .select({ amount: sql<number>`distinct ${payments.amountReceived}` })
      .from(payments)
      .where(and(eq(payments.provider, provider), eq(payments.method, 'stk'), isNotNull(payments.creditedAt), isNull(payments.providerReceipt)));
    const known: Known = { finished: new Set(), codes: new Set(), refs: new Set(), promptAmounts: new Set(prompts.map((p) => p.amount)) };
    for (let i = 0; i < rows.length; i += 1000) {
      const part = rows.slice(i, i + 1000);
      const codes = part.map((r) => r.code);
      const refs = [...new Set(part.map((r) => normalizeAccountRef(r.accountRef)).filter(Boolean))];
      const seen = await tx.select().from(payments).where(and(eq(payments.provider, provider), or(inArray(payments.providerReceipt, codes), inArray(payments.claimedReference, codes))));
      for (const p of seen) {
        if (p.providerReceipt && !waitsForCustomer(p)) known.finished.add(p.providerReceipt);
        else known.codes.add((p.providerReceipt ?? p.claimedReference)!);
      }
      if (!refs.length) continue;
      const found = await tx.select({ ref: sql<string>`upper(${customers.accountNumber})` }).from(customers).where(and(inArray(sql`upper(${customers.accountNumber})`, refs), isNull(customers.deletedAt)));
      for (const c of found) known.refs.add(c.ref);
    }
    return known;
  }

  /** What importing this statement would do right now. Saves nothing. */
  async preview(staff: StaffPrincipal, input: StatementInput) {
    const s = parseStatement(input.csv);
    const { known, accounts, accountId, before } = await this.db.tx(async (tx) => ({
      known: await this.lookAhead(tx, input.provider, s.rows),
      ...(await this.account(tx, input, s.preamble)),
      before: await this.sameFile(tx, input.provider, s.hash),
    }));

    const lines = new Array<{ row: StatementRow; d: Decision }>(s.rows.length);
    let next = 0;
    const work = async () => {
      while (next < s.rows.length) {
        const i = next++;
        const row = s.rows[i];
        const r = this.reported(staff.tenantId, input.provider, row, accountId);
        lines[i] = { row, d: this.atOnce(row, known) ?? (await this.db.withTenant(staff.tenantId, (tx) => this.decide(tx, r, row))) };
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));

    const totals = emptyTotals();
    for (const { row, d } of lines) addTo(totals, d.outcome, row.cents);
    totals.error.count = s.errors.length;
    // The lines a person should look at come first; the rest only up to a limit.
    const rank: Record<Decision['outcome'], number> = { held: 0, unmatched: 1, small: 1, claim: 2, credited: 3, recorded: 4 };
    const shown = [...lines].sort((a, b) => rank[a.d.outcome] - rank[b.d.outcome] || a.row.line - b.row.line).slice(0, PREVIEW_ROWS);
    const who = await this.names(shown.map(({ d }) => ('customerId' in d ? d.customerId : (d.payment?.customerId ?? null))));
    return {
      provider: input.provider,
      accounts,
      accountId,
      periodFrom: s.from?.toISOString() ?? null,
      periodTo: s.to?.toISOString() ?? null,
      payments: s.rows.length,
      ignored: s.ignored,
      totals,
      errors: s.errors,
      lines: shown.map(({ row, d }) => ({
        line: row.line,
        code: row.code,
        amount: row.cents / 100,
        paidAt: row.paidAt?.toISOString() ?? null,
        accountRef: row.accountRef || null,
        payer: row.payer,
        outcome: d.outcome,
        customer: who.get(('customerId' in d ? d.customerId : d.payment?.customerId) ?? '') ?? null,
      })),
      linesLeftOut: lines.length - shown.length,
      importedBefore: before,
    };
  }

  private async names(ids: (string | null)[]) {
    const list = [...new Set(ids.filter((id): id is string => !!id))];
    if (!list.length) return new Map<string, { id: string; name: string; accountNumber: string }>();
    const rows = await this.db.tx((tx) => tx.select({ id: customers.id, name: customers.fullName, accountNumber: customers.accountNumber }).from(customers).where(inArray(customers.id, list)));
    return new Map(rows.map((r) => [r.id, r]));
  }

  private async sameFile(tx: Tx, provider: StatementProvider, hash: string) {
    const [r] = await tx
      .select({ id: statementImports.id, at: statementImports.createdAt, by: staffUsers.fullName, status: statementImports.status, undo: statementImports.undoStatus })
      .from(statementImports)
      .leftJoin(staffUsers, eq(staffUsers.id, statementImports.importedById))
      .where(and(eq(statementImports.fileHash, hash), eq(statementImports.provider, provider)))
      .orderBy(desc(statementImports.createdAt))
      .limit(1);
    return r ? { id: r.id, at: r.at.toISOString(), by: r.by, status: r.status, undone: r.undo === 'done' } : null;
  }

  // ------------------------------------------------------------------ import

  async import(staff: StaffPrincipal, input: StatementInput) {
    const s = parseStatement(input.csv);
    const started = await this.db.tx(async (tx) => {
      await this.markStopped(tx);
      const { accountId } = await this.account(tx, input, s.preamble);
      const [made] = await tx
        .insert(statementImports)
        .values({
          tenantId: staff.tenantId,
          provider: input.provider,
          collectionAccountId: accountId,
          fileName: input.fileName?.slice(0, 200) || null,
          fileHash: s.hash,
          requestKey: input.requestKey ?? null,
          periodFrom: s.from,
          periodTo: s.to,
          lineCount: s.rows.length + s.errors.length,
          ignoredCount: s.ignored,
          importedById: staff.id,
        })
        .onConflictDoNothing()
        .returning();
      if (made) {
        for (let i = 0; i < s.errors.length; i += 500) {
          await tx.insert(statementImportLines).values(s.errors.slice(i, i + 500).map((e) => ({ tenantId: staff.tenantId, importId: made.id, line: e.line, code: e.code, outcome: 'error' as const, message: e.message })));
        }
        return { id: made.id, accountId, fresh: true };
      }
      const [again] = input.requestKey ? await tx.select({ id: statementImports.id }).from(statementImports).where(eq(statementImports.requestKey, input.requestKey)) : [];
      if (!again) throw conflict('STATEMENT_ALREADY_RUNNING', 'This statement is being imported right now. Look under Past imports in a moment.');
      return { id: again.id, accountId, fresh: false };
    });
    if (started.fresh) {
      await answerSoon(
        this.run(staff, started.id, input.provider, s.rows, started.accountId).catch(async (err: unknown) => {
          this.logger.error({ err, importId: started.id }, 'Statement import stopped');
          await this.db.withTenant(staff.tenantId, (tx) => tx.update(statementImports).set({ status: 'stopped' }).where(eq(statementImports.id, started.id))).catch(() => undefined);
        }),
      );
    }
    return this.get(started.id);
  }

  private async run(staff: StaffPrincipal, importId: string, provider: StatementProvider, rows: StatementRow[], accountId: string | null): Promise<void> {
    for (let i = 0; i < rows.length; i += CHUNK) {
      const notices = noNotices();
      for (const row of rows.slice(i, i + CHUNK)) await this.importLine(staff, importId, this.reported(staff.tenantId, provider, row, accountId), row, notices);
      await this.db.withTenant(staff.tenantId, (tx) => tx.update(statementImports).set({ updatedAt: new Date() }).where(eq(statementImports.id, importId)));
      await this.ledger.deliver(staff.tenantId, notices);
    }
    await this.db.withTenant(staff.tenantId, async (tx) => {
      const [done] = await tx.update(statementImports).set({ status: 'completed', completedAt: new Date() }).where(eq(statementImports.id, importId)).returning();
      // The time M-Pesa could no longer be asked about is in this statement.
      if (done.collectionAccountId && done.periodFrom && done.periodTo) {
        await tx
          .update(missedPaymentChecks)
          .set({ gapFrom: null, gapTo: null })
          .where(and(eq(missedPaymentChecks.accountId, done.collectionAccountId), sql`${missedPaymentChecks.gapFrom} >= ${done.periodFrom}`, sql`${missedPaymentChecks.gapTo} <= ${done.periodTo}`));
      }
    });
  }

  /** The money and the record of it are saved together, or neither is. */
  private async importLine(staff: StaffPrincipal, importId: string, r: ReportedPayment, row: StatementRow, notices: PaymentNotices): Promise<void> {
    const line = { tenantId: staff.tenantId, importId, line: row.line, code: row.code, amountCents: row.cents, paidAt: row.paidAt, accountRef: row.accountRef.slice(0, 40) || null };
    for (let attempt = 1; ; attempt++) {
      const mine = noNotices();
      try {
        await this.db.withTenant(staff.tenantId, async (tx) => {
          const res = await this.apply(tx, staff.id, r, row, mine);
          await tx.insert(statementImportLines).values({ ...line, outcome: res.outcome, message: res.message, paymentId: res.paymentId, createdPayment: res.created, creditedPayment: res.credited });
        });
        notices.credited.push(...mine.credited);
        notices.isp.push(...mine.isp);
        return;
      } catch (err) {
        if (attempt < 3 && lostRace(err)) continue;
        this.logger.error({ err, importId, line: row.line }, 'Statement line failed');
        const message = 'This line could not be saved. Import the file again: lines that were saved are not repeated.';
        await this.db.withTenant(staff.tenantId, (tx) => tx.insert(statementImportLines).values({ ...line, outcome: 'error', message }).onConflictDoNothing());
        return;
      }
    }
  }

  // ------------------------------------------------------------------ history

  /** An import cut off by a restart says so, and no longer blocks the same file. */
  private async markStopped(tx: Tx): Promise<void> {
    await tx.update(statementImports).set({ status: 'stopped' }).where(and(eq(statementImports.status, 'running'), lt(statementImports.updatedAt, new Date(Date.now() - STALE_MS))));
  }

  private async read(tx: Tx, where: ReturnType<typeof and>, limit: number, offset = 0) {
    const asked = alias(staffUsers, 'asked');
    const decided = alias(staffUsers, 'decided');
    const rows = await tx
      .select({ i: statementImports, by: staffUsers.fullName, account: tenantCollectionAccounts.displayName, askedBy: asked.fullName, decidedBy: decided.fullName })
      .from(statementImports)
      .leftJoin(staffUsers, eq(staffUsers.id, statementImports.importedById))
      .leftJoin(asked, eq(asked.id, statementImports.undoRequestedById))
      .leftJoin(decided, eq(decided.id, statementImports.undoDecidedById))
      .leftJoin(tenantCollectionAccounts, eq(tenantCollectionAccounts.id, statementImports.collectionAccountId))
      .where(where)
      .orderBy(desc(statementImports.createdAt))
      .limit(limit)
      .offset(offset);
    if (!rows.length) return [];
    const sums = await tx
      .select({
        id: statementImportLines.importId,
        outcome: statementImportLines.outcome,
        count: sql<number>`count(*)::int`,
        cents,
        created: sql<number>`count(*) filter (where ${statementImportLines.createdPayment})::int`,
        undoable: sql<number>`count(*) filter (where ${statementImportLines.creditedPayment} or (${statementImportLines.createdPayment} and ${statementImportLines.outcome} in ('unmatched', 'held', 'small')))::int`,
        reversed: sql<number>`count(*) filter (where ${statementImportLines.undoResult} = 'reversed')::int`,
        withdrawn: sql<number>`count(*) filter (where ${statementImportLines.undoResult} = 'withdrawn')::int`,
        kept: sql<number>`count(*) filter (where ${statementImportLines.undoResult} = 'kept')::int`,
      })
      .from(statementImportLines)
      .where(inArray(statementImportLines.importId, rows.map((r) => r.i.id)))
      .groupBy(statementImportLines.importId, statementImportLines.outcome);
    return rows.map(({ i, by, account, askedBy, decidedBy }) => {
      const mine = sums.filter((s) => s.id === i.id);
      const totals = emptyTotals();
      for (const s of mine) totals[s.outcome] = { count: s.count, amount: s.cents / 100 };
      const sum = (k: 'created' | 'undoable' | 'reversed' | 'withdrawn' | 'kept') => mine.reduce((n, s) => n + s[k], 0);
      return {
        id: i.id,
        provider: i.provider,
        account,
        accountId: i.collectionAccountId,
        fileName: i.fileName,
        status: i.status,
        periodFrom: i.periodFrom?.toISOString() ?? null,
        periodTo: i.periodTo?.toISOString() ?? null,
        importedBy: by,
        createdAt: i.createdAt.toISOString(),
        completedAt: i.completedAt?.toISOString() ?? null,
        payments: i.lineCount,
        ignored: i.ignoredCount,
        totals,
        created: sum('created'),
        undoable: sum('undoable'),
        undo: i.undoStatus
          ? {
              status: i.undoStatus,
              reason: i.undoReason,
              requestedBy: askedBy,
              requestedById: i.undoRequestedById,
              requestedAt: i.undoRequestedAt?.toISOString() ?? null,
              decidedBy,
              undoneAt: i.undoneAt?.toISOString() ?? null,
              reversed: sum('reversed'),
              withdrawn: sum('withdrawn'),
              kept: sum('kept'),
            }
          : null,
      };
    });
  }

  async list(q: { page: number; limit: number; undo?: 'requested' }) {
    return this.db.tx(async (tx) => {
      await this.markStopped(tx);
      const where = q.undo ? inArray(statementImports.undoStatus, ['requested', 'running']) : undefined;
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(statementImports).where(where);
      return paged(await this.read(tx, where, q.limit, offsetOf(q)), total, q);
    });
  }

  /** One import, with the counts older screens expect and the lines that could not be read. */
  async get(id: string) {
    return this.db.tx(async (tx) => {
      const [r] = await this.read(tx, eq(statementImports.id, id), 1);
      if (!r) throw notFound('Statement', 'STATEMENT_NOT_FOUND');
      const errors = await tx
        .select({ line: statementImportLines.line, code: statementImportLines.code, message: statementImportLines.message })
        .from(statementImportLines)
        .where(and(eq(statementImportLines.importId, id), eq(statementImportLines.outcome, 'error')))
        .orderBy(asc(statementImportLines.line))
        .limit(200);
      const t = r.totals;
      return {
        ...r,
        rows: r.payments - t.error.count,
        credited: t.credited.count + t.claim.count,
        matchedClaims: t.claim.count,
        duplicates: t.recorded.count,
        held: t.held.count,
        unmatched: t.unmatched.count,
        skipped: r.ignored,
        errors: errors.map((e) => ({ line: e.line, code: e.code, message: e.message ?? '' })),
      };
    });
  }

  async lines(id: string, q: { page: number; limit: number; outcome?: StatementOutcome }) {
    return this.db.tx(async (tx) => {
      const [found] = await tx.select({ id: statementImports.id }).from(statementImports).where(eq(statementImports.id, id));
      if (!found) throw notFound('Statement', 'STATEMENT_NOT_FOUND');
      const where = and(eq(statementImportLines.importId, id), q.outcome ? eq(statementImportLines.outcome, q.outcome) : undefined);
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(statementImportLines).where(where);
      const rows = await tx
        .select({ l: statementImportLines, status: payments.status, customerId: customers.id, name: customers.fullName, accountNumber: customers.accountNumber })
        .from(statementImportLines)
        .leftJoin(payments, eq(payments.id, statementImportLines.paymentId))
        .leftJoin(customers, eq(customers.id, payments.customerId))
        .where(where)
        .orderBy(asc(statementImportLines.line))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map(({ l, status, customerId, name, accountNumber }) => ({
          line: l.line,
          code: l.code,
          amount: l.amountCents === null ? null : l.amountCents / 100,
          paidAt: l.paidAt?.toISOString() ?? null,
          accountRef: l.accountRef,
          outcome: l.outcome,
          message: l.message,
          paymentId: l.paymentId,
          paymentStatus: status,
          customer: customerId ? { id: customerId, name, accountNumber } : null,
          undoResult: l.undoResult,
          undoMessage: l.undoMessage,
        })),
        total,
        q,
      );
    });
  }
}

type Totals = Record<StatementOutcome, { count: number; amount: number }>;
const emptyTotals = (): Totals =>
  Object.fromEntries((['credited', 'claim', 'recorded', 'held', 'unmatched', 'small', 'error'] as const).map((k) => [k, { count: 0, amount: 0 }])) as Totals;
/** `amount` is in shillings, added up in cents. */
const addTo = (t: Totals, k: StatementOutcome, c: number) => {
  t[k] = { count: t[k].count + 1, amount: (Math.round(t[k].amount * 100) + c) / 100 };
};
