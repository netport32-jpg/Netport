import { EntitlementsService } from '../entitlements/entitlements.service';
import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customerCredits,
  customers,
  importMappings,
  importRunItems,
  importRuns,
  invoices,
  legacyPayments,
  payments,
  radiusSessions,
  serviceAccounts,
  subscriptions,
  tenantSettings,
} from '../database/schema';
import { encryptSecret } from '../common/crypto';
import { csvRow } from '../common/csv';
import { conflict, notFound, unprocessable } from '../common/errors';
import { BillingService } from '../billing/billing.service';
import { CustomFieldsService, defOf } from './custom-fields.service';
import { CUSTOM_PREFIX, fieldsFor, guessColumns, mappingSchema, type ImportPayload, type ImportTarget } from './import-fields';
import { DEFAULT_SOURCE, planCustomers, planPayments, type Plan, type PlanContext, type PlannedCustomer, type PlannedPayment, type RowIssue } from './import-planner';

const APPLY_CHUNK = 200;
const UNDO_WINDOW_MS = 24 * 3_600_000;
/** Kept on the run for the error report; the UI shows the first ones. */
const MAX_STORED_ISSUES = 5000;

export const mappingInputSchema = z.object({ name: z.string().trim().min(2).max(60), target: z.enum(['customers', 'payments']), mapping: mappingSchema }).strict();

type Staff = { id: string; tenantId: string };
type RunRow = typeof importRuns.$inferSelect;

export function toRunDto(r: RunRow) {
  return {
    id: r.id,
    target: r.target,
    fileName: r.fileName,
    sourceSystem: r.sourceSystem,
    status: r.status,
    totalRows: r.totalRows,
    createdCount: r.createdCount,
    skippedCount: r.skippedCount,
    errorCount: r.errorCount,
    createdAt: r.createdAt.toISOString(),
    completedAt: r.completedAt?.toISOString() ?? null,
    undoneAt: r.undoneAt?.toISOString() ?? null,
    canUndo: r.status !== 'undone' && r.createdCount > 0 && Date.now() - r.createdAt.getTime() < UNDO_WINDOW_MS,
  };
}

/**
 * Mapping importer (MASTER_PLAN §25.1): customers with their services, packages, paid-until
 * dates, opening balances and custom fields; or the old system's payment history as a
 * read-only ledger. Re-importing the same file is safe (old IDs / phones / fingerprints).
 * Imports send no SMS: the ISP announces the move when ready.
 */
@Injectable()
export class ImportsService {
  private readonly logger = new Logger(ImportsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly customFields: CustomFieldsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** What the mapping screen needs: target fields, custom fields, a first guess for this file. */
  async fields(target: ImportTarget, headers: string[]) {
    const custom = target === 'customers' ? await this.customFields.list('customer') : [];
    return {
      fields: fieldsFor(target),
      customFields: custom.map((c) => ({ key: `${CUSTOM_PREFIX}${c.key}`, label: c.label, type: c.type, required: c.required })),
      guess: guessColumns(target, headers, custom),
    };
  }

  private async context(tx: Tx, tenantId: string): Promise<PlanContext> {
    const [s] = await tx.select({ tz: tenantSettings.timezone }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return { tz: s?.tz ?? 'Africa/Nairobi', customDefs: (await this.customFields.defs(tx, 'customer')).map(defOf) };
  }

  private plan(tx: Tx, payload: ImportPayload, ctx: PlanContext): Promise<Plan<PlannedCustomer> | Plan<PlannedPayment>> {
    return payload.target === 'customers' ? planCustomers(tx, payload, ctx) : planPayments(tx, payload, ctx);
  }

  async dryRun(tenantId: string, payload: ImportPayload) {
    return this.db.tx(async (tx) => {
      const p = await this.plan(tx, payload, await this.context(tx, tenantId));
      return {
        target: payload.target,
        totalRows: p.totalRows,
        willCreate: p.records.length,
        willSkip: p.skipped.length,
        errorCount: p.errors.length,
        errors: p.errors.slice(0, 500),
        skipped: p.skipped.slice(0, 200),
        preview: payload.target === 'customers' ? (p.records as PlannedCustomer[]).slice(0, 10).map(previewCustomer) : (p.records as PlannedPayment[]).slice(0, 10).map(previewPayment),
      };
    });
  }

  /** Imports the valid rows (the dry run showed which), in batches, and records what it made. */
  async run(staff: Staff, payload: ImportPayload) {
    const { plan, run } = await this.db.tx(async (tx) => {
      // One import at a time per ISP: two overlapping files could both pass the duplicate checks.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`import:${staff.tenantId}`}))`);
      const [busy] = await tx
        .select({ id: importRuns.id })
        .from(importRuns)
        .where(and(eq(importRuns.status, 'failed'), sql`${importRuns.completedAt} is null`, sql`${importRuns.createdAt} > now() - interval '15 minutes'`));
      if (busy) throw conflict('IMPORT_RUNNING', 'Another import is still running. Try again in a moment.');
      const plan = await this.plan(tx, payload, await this.context(tx, staff.tenantId));
      if (!plan.records.length) throw unprocessable('NOTHING_TO_IMPORT', plan.errors.length ? 'No row can be imported: fix the errors and try again' : 'Every row is already in NetPort', { errors: plan.errors.slice(0, 50) });
      if (payload.target === 'customers') {
        // Only people with paid-up service count: old and lapsed customers are always welcome.
        const now = new Date();
        const live = (plan.records as PlannedCustomer[]).filter((c) => c.expiresAt && c.expiresAt > now).length;
        await this.entitlements.assertCanAdd(tx, staff.tenantId, 'customers', live);
      }
      // "failed" until it completes: a crash leaves a run that can still be undone.
      const [run] = await tx
        .insert(importRuns)
        .values({
          tenantId: staff.tenantId,
          target: payload.target,
          fileName: payload.fileName ?? null,
          sourceSystem: payload.mapping.sourceSystem ?? DEFAULT_SOURCE,
          mapping: payload.mapping,
          status: 'failed',
          totalRows: plan.totalRows,
          createdById: staff.id,
        })
        .returning();
      return { plan, run };
    });

    const issues: RowIssue[] = [...plan.errors];
    let created = 0;
    let skipped = plan.skipped.length;
    const records = plan.records as (PlannedCustomer | PlannedPayment)[];
    for (let i = 0; i < records.length; i += APPLY_CHUNK) {
      const chunk = records.slice(i, i + APPLY_CHUNK);
      try {
        const r = await this.db.tx((tx) => this.apply(tx, staff, run, payload.target, chunk));
        created += r.created;
        skipped += r.skipped;
      } catch (err) {
        // Something changed since planning (a racing edit): retry row by row so one row can't sink 200.
        this.logger.warn({ err, runId: run.id }, 'Import chunk failed; retrying row by row');
        for (const rec of chunk) {
          try {
            const r = await this.db.tx((tx) => this.apply(tx, staff, run, payload.target, [rec]));
            created += r.created;
            skipped += r.skipped;
          } catch (rowErr) {
            issues.push({ row: rec.row, field: null, message: friendly(rowErr) });
          }
        }
      }
    }
    issues.sort((a, b) => a.row - b.row);

    const [done] = await this.db.tx((tx) =>
      tx
        .update(importRuns)
        .set({
          status: created > 0 || issues.length === 0 ? 'completed' : 'failed',
          createdCount: created,
          skippedCount: skipped,
          errorCount: issues.length,
          errors: [...issues, ...plan.skipped.map((s) => ({ ...s, message: `Skipped: ${s.message}` }))].slice(0, MAX_STORED_ISSUES),
          completedAt: new Date(),
        })
        .where(eq(importRuns.id, run.id))
        .returning(),
    );
    return { ...toRunDto(done), errors: issues.slice(0, 200) };
  }

  private async apply(tx: Tx, staff: Staff, run: RunRow, target: ImportTarget, chunk: (PlannedCustomer | PlannedPayment)[]): Promise<{ created: number; skipped: number }> {
    if (target === 'payments') {
      const rows = chunk as PlannedPayment[];
      const inserted = await tx
        .insert(legacyPayments)
        .values(rows.map((p) => ({ tenantId: staff.tenantId, customerId: p.customerId, amount: p.amount, paidAt: p.paidAt, method: p.method, reference: p.reference, note: p.note, externalRef: p.externalRef, sourceSystem: run.sourceSystem, importRunId: run.id })))
        .onConflictDoNothing()
        .returning({ id: legacyPayments.id });
      if (inserted.length) await tx.insert(importRunItems).values(inserted.map((x) => ({ tenantId: staff.tenantId, runId: run.id, entity: 'legacy_payment' as const, entityId: x.id })));
      return { created: inserted.length, skipped: rows.length - inserted.length };
    }

    const rows = chunk as PlannedCustomer[];
    const numbers = await this.billing.reserveAccountNumbers(tx, staff.tenantId, rows.filter((r) => !r.accountNumber).length);
    const now = new Date();
    const live = (r: PlannedCustomer) => !!r.plan && !!r.expiresAt && r.expiresAt > now;
    const inserted = await tx
      .insert(customers)
      .values(
        rows.map((r) => ({
          tenantId: staff.tenantId,
          accountNumber: r.accountNumber ?? numbers.shift()!,
          fullName: r.fullName,
          phone: r.phone,
          email: r.email,
          address: r.address,
          area: r.area,
          notes: r.notes,
          tags: r.tags,
          customFields: r.customFields,
          externalRef: r.externalRef,
          sourceSystem: r.externalRef ? run.sourceSystem : null,
          status: live(r) ? ('active' as const) : r.plan && r.expiresAt ? ('expired' as const) : ('pending' as const),
        })),
      )
      .returning({ id: customers.id, phone: customers.phone });
    const idOf = new Map(inserted.map((c) => [c.phone, c.id]));

    const subs = rows.filter((r) => r.plan);
    if (subs.length) {
      await tx.insert(subscriptions).values(
        subs.map((r) => ({
          tenantId: staff.tenantId,
          customerId: idOf.get(r.phone)!,
          planId: r.plan!.id,
          status: live(r) ? ('active' as const) : r.expiresAt ? ('expired' as const) : ('pending' as const),
          startedAt: r.expiresAt ? now : null,
          expiresAt: r.expiresAt,
        })),
      );
    }
    const services = rows.filter((r) => r.service);
    if (services.length) {
      await tx.insert(serviceAccounts).values(
        services.map((r) => ({
          tenantId: staff.tenantId,
          customerId: idOf.get(r.phone)!,
          nasId: r.service!.nasId,
          type: r.service!.type,
          username: r.service!.username,
          passwordEnc: r.service!.password ? encryptSecret(r.service!.password, staff.tenantId) : null,
          profile: r.plan?.serviceProfile ?? null,
          framedIp: r.service!.framedIp,
          // Off until paid (or the paid-until date says so): RADIUS refuses suspended accounts.
          status: live(r) ? ('active' as const) : ('suspended' as const),
          externalRef: r.externalRef,
          sourceSystem: r.externalRef ? run.sourceSystem : null,
        })),
      );
    }
    const label = run.sourceSystem && run.sourceSystem !== DEFAULT_SOURCE ? ` from ${run.sourceSystem}` : '';
    const credits = rows.filter((r) => r.balance > 0);
    if (credits.length) {
      await tx.insert(customerCredits).values(
        credits.map((r) => ({ tenantId: staff.tenantId, customerId: idOf.get(r.phone)!, amount: r.balance, kind: 'adjustment' as const, note: `Opening balance${label} (import)`, createdById: staff.id })),
      );
    }
    // What they owe becomes an invoice without a package: paid first, before any renewal.
    for (const r of rows.filter((x) => x.balance < 0)) {
      await tx.insert(invoices).values({
        tenantId: staff.tenantId,
        customerId: idOf.get(r.phone)!,
        number: await this.billing.nextInvoiceNumber(tx, staff.tenantId),
        kind: 'manual',
        subtotal: -r.balance,
        amount: -r.balance,
        periodDays: 0,
        description: `Opening balance${label}`,
        dueAt: now,
      });
    }
    await tx.insert(importRunItems).values(inserted.map((c) => ({ tenantId: staff.tenantId, runId: run.id, entity: 'customer' as const, entityId: c.id })));
    return { created: inserted.length, skipped: 0 };
  }

  /**
   * Within 24 h: removes what the run created, except customers who have since paid, signed in
   * or connected (those stay, and are listed). Legacy payments are simply removed.
   */
  async undo(runId: string) {
    return this.db.tx(async (tx) => {
      const [run] = await tx.select().from(importRuns).where(eq(importRuns.id, runId)).for('update');
      if (!run) throw notFound('Import', 'IMPORT_NOT_FOUND');
      if (run.status === 'undone') return { removed: 0, kept: [] as { id: string; accountNumber: string; reason: string }[], ...toRunDto(run) };
      if (Date.now() - run.createdAt.getTime() > UNDO_WINDOW_MS) throw conflict('UNDO_EXPIRED', 'Imports can be undone for 24 hours');

      let removed = 0;
      const kept: { id: string; accountNumber: string; reason: string }[] = [];
      if (run.target === 'payments') {
        removed = (await tx.delete(legacyPayments).where(eq(legacyPayments.importRunId, run.id)).returning({ id: legacyPayments.id })).length;
      } else {
        const ids = (await tx.select({ id: importRunItems.entityId }).from(importRunItems).where(and(eq(importRunItems.runId, run.id), eq(importRunItems.entity, 'customer')))).map((r) => r.id);
        for (let i = 0; i < ids.length; i += 500) {
          const chunk = ids.slice(i, i + 500);
          // Qualified by hand: inside a subquery Drizzle renders the outer column as a bare "id".
          const cid = sql`"customers"."id"`;
          const rows = await tx
            .select({
              id: customers.id,
              accountNumber: customers.accountNumber,
              signedIn: sql<boolean>`${customers.lastLoginAt} is not null`,
              paid: sql<boolean>`exists (select 1 from ${payments} p where p.customer_id = ${cid})`,
              paidInvoice: sql<boolean>`exists (select 1 from ${invoices} i where i.customer_id = ${cid} and i.status = 'paid')`,
              // Money that is not only what the file said they had: moved here, given by staff or earned.
              money: sql<boolean>`exists (select 1 from ${customerCredits} cc where cc.customer_id = ${cid} and (cc.kind <> 'adjustment' or cc.request_key is not null))`,
              connected: sql<boolean>`exists (select 1 from ${radiusSessions} r join ${serviceAccounts} s on s.id = r.service_account_id where s.customer_id = ${cid})`,
            })
            .from(customers)
            .where(inArray(customers.id, chunk))
            .for('update');
          const removable: string[] = [];
          for (const r of rows) {
            const reason = r.paid || r.paidInvoice ? 'has paid since' : r.money ? 'has credit since' : r.signedIn ? 'has signed in' : r.connected ? 'has connected' : null;
            if (reason) kept.push({ id: r.id, accountNumber: r.accountNumber, reason });
            else removable.push(r.id);
          }
          // Cascades: subscriptions, services, opening-balance credits and invoices, legacy payments.
          // The database lets those balances go only for an import this recent, and logs each one.
          if (removable.length) removed += (await tx.delete(customers).where(inArray(customers.id, removable)).returning({ id: customers.id })).length;
        }
      }
      const [done] = await tx.update(importRuns).set({ status: 'undone', undoneAt: new Date() }).where(eq(importRuns.id, run.id)).returning();
      return { removed, kept, ...toRunDto(done) };
    });
  }

  async list() {
    return this.db.tx(async (tx) => (await tx.select().from(importRuns).orderBy(desc(importRuns.createdAt)).limit(50)).map(toRunDto));
  }

  async get(id: string) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(importRuns).where(eq(importRuns.id, id));
      if (!r) throw notFound('Import', 'IMPORT_NOT_FOUND');
      return { ...toRunDto(r), errors: r.errors.slice(0, 500) };
    });
  }

  /** Downloadable error report: one line per problem, row numbers as in their spreadsheet. */
  async errorsCsv(id: string): Promise<string> {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(importRuns).where(eq(importRuns.id, id));
      if (!r) throw notFound('Import', 'IMPORT_NOT_FOUND');
      const labels = new Map(fieldsFor(r.target).map((f) => [f.key, f.label]));
      return [csvRow(['row', 'column', 'problem']), ...r.errors.map((e) => csvRow([e.row, e.field ? (labels.get(e.field) ?? e.field) : '', e.message]))].join('\r\n') + '\r\n';
    });
  }

  // ---------------------------------------------------------------- saved mappings

  async mappings(target?: ImportTarget) {
    return this.db.tx(async (tx) =>
      (await tx.select().from(importMappings).where(target ? eq(importMappings.target, target) : undefined).orderBy(importMappings.name)).map((m) => ({
        id: m.id,
        name: m.name,
        target: m.target,
        mapping: mappingSchema.parse(m.mapping),
        updatedAt: m.updatedAt.toISOString(),
      })),
    );
  }

  /** Saving under an existing name replaces it (the usual "update my Splynx mapping"). */
  async saveMapping(staff: Staff, raw: z.input<typeof mappingInputSchema>) {
    const b = mappingInputSchema.parse(raw);
    return this.db.tx(async (tx) => {
      const mapping = b.mapping as unknown as Record<string, unknown>;
      const [existing] = await tx.select({ id: importMappings.id }).from(importMappings).where(sql`lower(${importMappings.name}) = ${b.name.toLowerCase()}`).for('update');
      const [m] = existing
        ? await tx.update(importMappings).set({ name: b.name, target: b.target, mapping, updatedAt: new Date() }).where(eq(importMappings.id, existing.id)).returning()
        : await tx.insert(importMappings).values({ tenantId: staff.tenantId, name: b.name, target: b.target, mapping, createdById: staff.id }).returning();
      return { id: m.id, name: m.name, target: m.target, mapping: b.mapping, updatedAt: m.updatedAt.toISOString() };
    });
  }

  async deleteMapping(id: string) {
    return this.db.tx(async (tx) => {
      const [m] = await tx.delete(importMappings).where(eq(importMappings.id, id)).returning({ id: importMappings.id });
      if (!m) throw notFound('Mapping', 'MAPPING_NOT_FOUND');
      return { success: true as const };
    });
  }
}

const previewCustomer = (r: PlannedCustomer) => ({
  row: r.row,
  fullName: r.fullName,
  phone: r.phone,
  accountNumber: r.accountNumber,
  externalRef: r.externalRef,
  plan: r.plan?.name ?? null,
  expiresAt: r.expiresAt?.toISOString() ?? null,
  balance: r.balance,
  username: r.service?.username ?? null,
  serviceType: r.service?.type ?? null,
  tags: r.tags,
  customFields: r.customFields,
});
const previewPayment = (r: PlannedPayment) => ({ row: r.row, customerId: r.customerId, amount: r.amount, paidAt: r.paidAt.toISOString(), method: r.method, reference: r.reference });

function friendly(err: unknown): string {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string }; message?: string };
  const code = e.code ?? e.cause?.code;
  const constraint = e.constraint ?? e.cause?.constraint ?? '';
  if (code === '23505') {
    if (constraint.includes('phone')) return 'Phone was taken by another customer meanwhile';
    if (constraint.includes('user')) return 'Username was taken meanwhile';
    if (constraint.includes('account')) return 'Account number was taken meanwhile';
    if (constraint.includes('email')) return 'Email was taken meanwhile';
    return 'Already exists';
  }
  return 'Could not import this row';
}
