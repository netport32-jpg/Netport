import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { BillingService } from '../billing/billing.service';
import { conflict, notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { DatabaseService, type Tx } from '../database/database.service';
import { payments, statementImportLines, statementImports } from '../database/schema';
import { PaymentLedger, type PaymentRow } from './payment-ledger.service';
import { ReversalsService } from './reversals.service';
import { StatementImportService, answerSoon } from './statement-import.service';

type ImportRow = typeof statementImports.$inferSelect;
type LineRow = typeof statementImportLines.$inferSelect;
type UndoResult = { result: 'reversed' | 'withdrawn' | 'kept'; message?: string };

/**
 * Takes back what one import did, and only that: credits it made are reversed with a linked line,
 * and payments it left waiting are withdrawn. Rows are never deleted. Two people, as for a refund.
 */
@Injectable()
export class StatementUndoService {
  private readonly logger = new Logger(StatementUndoService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly reversals: ReversalsService,
    private readonly billing: BillingService,
    private readonly imports: StatementImportService,
  ) {}

  private async lock(tx: Tx, id: string): Promise<ImportRow> {
    const [i] = await tx.select().from(statementImports).where(eq(statementImports.id, id)).for('update');
    if (!i) throw notFound('Statement', 'STATEMENT_NOT_FOUND');
    return i;
  }

  async request(staff: StaffPrincipal, id: string, reason: string) {
    await this.db.tx(async (tx) => {
      const i = await this.lock(tx, id);
      if (i.undoStatus) return; // asked twice, or decided already: show how it stands
      if (i.status === 'running') throw conflict('STATEMENT_RUNNING', 'This statement is still being imported. Wait until it is finished.');
      await tx.update(statementImports).set({ undoStatus: 'requested', undoReason: reason, undoRequestedById: staff.id, undoRequestedAt: new Date() }).where(eq(statementImports.id, id));
    });
    return this.imports.get(id);
  }

  async reject(staff: StaffPrincipal, id: string) {
    await this.db.tx(async (tx) => {
      const i = await this.lock(tx, id);
      if (i.undoStatus !== 'requested') throw conflict('UNDO_NOT_PENDING', 'Nobody is waiting for a decision on this import.');
      await tx.update(statementImports).set({ undoStatus: null, undoReason: null, undoRequestedById: null, undoRequestedAt: null }).where(eq(statementImports.id, id));
      this.logger.log({ importId: id, by: staff.id }, 'Undo of a statement import refused');
    });
    return this.imports.get(id);
  }

  /** Safe to press again: a line that was dealt with is left alone, one that was cut off is finished. */
  async approve(staff: StaffPrincipal, id: string) {
    const i = await this.db.tx(async (tx) => {
      const row = await this.lock(tx, id);
      if (row.undoStatus === 'done') return null;
      if (!row.undoStatus) throw conflict('UNDO_NOT_PENDING', 'Nobody asked to undo this import.');
      if (row.undoStatus === 'running') return row;
      const undoSelfApproved = await this.reversals.assertMayApprove(tx, staff, row.undoRequestedById);
      const [u] = await tx.update(statementImports).set({ undoStatus: 'running', undoDecidedById: staff.id, undoSelfApproved }).where(eq(statementImports.id, id)).returning();
      return u;
    });
    if (i) {
      await answerSoon(this.run(staff.tenantId, i, staff.id).catch((err: unknown) => this.logger.error({ err, importId: id }, 'Undo of a statement import stopped')));
    }
    return this.imports.get(id);
  }

  private async run(tenantId: string, i: ImportRow, staffId: string): Promise<void> {
    const todo = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ id: statementImportLines.id })
        .from(statementImportLines)
        .where(and(eq(statementImportLines.importId, i.id), isNull(statementImportLines.undoResult), or(eq(statementImportLines.creditedPayment, true), eq(statementImportLines.createdPayment, true))))
        .orderBy(asc(statementImportLines.line)),
    );
    let failed = 0;
    for (const { id } of todo) {
      try {
        await this.db.withTenant(tenantId, (tx) => this.undoLine(tx, i, id, staffId));
      } catch (err) {
        failed++;
        this.logger.error({ err, importId: i.id, lineId: id }, 'Undo of a statement line failed');
      }
    }
    // A line that failed changed nothing and has no result: approving again tries it again.
    if (!failed) await this.db.withTenant(tenantId, (tx) => tx.update(statementImports).set({ undoStatus: 'done', undoneAt: new Date() }).where(and(eq(statementImports.id, i.id), eq(statementImports.undoStatus, 'running'))));
  }

  private async undoLine(tx: Tx, i: ImportRow, lineId: string, staffId: string): Promise<void> {
    const [l] = await tx.select().from(statementImportLines).where(eq(statementImportLines.id, lineId)).for('update');
    if (!l || l.undoResult || !l.paymentId) return;
    const p = await this.ledger.lock(tx, l.paymentId);
    const done: UndoResult = p ? await this.undoPayment(tx, i, l, p, staffId) : { result: 'kept', message: 'The payment is gone.' };
    await tx.update(statementImportLines).set({ undoResult: done.result, undoMessage: done.message ?? null }).where(eq(statementImportLines.id, l.id));
  }

  private async undoPayment(tx: Tx, i: ImportRow, l: LineRow, p: PaymentRow, staffId: string): Promise<UndoResult> {
    if (l.creditedPayment) {
      const holder = await this.ledger.holder(tx, p);
      if (holder) await this.ledger.lockCustomer(tx, holder);
      const refused = await this.reversals.takeBack(tx, p, {
        reason: `Statement import undone: ${i.undoReason ?? ''}`.slice(0, 300),
        requestedById: i.undoRequestedById,
        decidedById: i.undoDecidedById ?? staffId,
        selfApproved: i.undoSelfApproved,
        reference: 'IMPORT UNDONE',
      });
      if (refused) return { result: 'kept', message: refused };
      await this.release(tx, p, i.id);
      // As for any refund: the internet time already given stays, so the account can go below zero.
      const balance = await this.billing.balance(tx, holder!);
      return { result: 'reversed', message: balance < 0 ? `The customer now owes KES ${-balance}. Their internet time was not changed.` : undefined };
    }
    if (p.creditedAt || p.status !== 'pending_approval') return { result: 'kept', message: 'Your team has already decided on this payment.' };
    if ((p.raw as { claimedByCustomerId?: string } | null)?.claimedByCustomerId) return { result: 'kept', message: 'A customer has reported this payment as theirs. Decide on it under Unmatched payments.' };
    await tx.update(payments).set({ status: 'failed', failureReason: 'The statement import was undone', approvedById: staffId, approvedAt: new Date() }).where(eq(payments.id, p.id));
    await this.ledger.event(tx, p, 'import_undone', 'failed', { importId: i.id, by: staffId });
    await this.release(tx, p, i.id);
    return { result: 'withdrawn' };
  }

  /** The code can be recorded again, by the right statement or by M-Pesa. It stays searchable here. */
  private async release(tx: Tx, p: PaymentRow, importId: string): Promise<void> {
    if (!p.providerReceipt) return;
    await tx
      .update(payments)
      .set({ providerReceipt: null, claimedReference: p.providerReceipt, raw: sql`coalesce(${payments.raw}, '{}'::jsonb) || ${JSON.stringify({ receipt: p.providerReceipt, importUndone: importId })}::jsonb` })
      .where(eq(payments.id, p.id));
  }
}
