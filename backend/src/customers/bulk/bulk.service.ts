import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { AuditService } from '../../audit/audit.service';
import { BillingService, validityOf } from '../../billing/billing.service';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../../common/errors';
import { nextTenantNumber } from '../../common/numbering';
import { offsetOf, paged, type PageQuery } from '../../common/pagination';
import type { StaffPrincipal } from '../../common/principal';
import { DatabaseService, type Tx } from '../../database/database.service';
import {
  bulkChangeItems,
  bulkChanges,
  customers,
  payments,
  plans,
  serviceExtensions,
  subscriptionChanges,
  subscriptions,
  type BulkParams,
  type BulkValues,
  type BulkWho,
} from '../../database/schema';
import { WebhookEvents } from '../../developer/webhook-events';
import { MessagingService } from '../../messaging/messaging.service';
import { estimateSmsSegments } from '../../messaging/sms-segments';
import { AccessQueueService } from '../../network/access-queue.service';
import { ReversalsService } from '../../payments/reversals.service';
import { QUEUES, QueueService } from '../../queues/queue.service';
import { CustomerControlService } from '../control/customer-control.service';
import { customerConds } from '../customer-filter';
import { CustomersService, webhookCustomer } from '../customers.service';
import { BULK_ALONE, BULK_APPROVAL_HOURS, BULK_MAX, BULK_NEEDS, BULK_UNDO_HOURS, fingerprint, judge, moved, type BulkFacts, type PlanFacts, type Verdict } from './bulk-rules';

type Row = typeof bulkChanges.$inferSelect;
type Item = typeof bulkChangeItems.$inferSelect;
type Actor = { id: string; tenantId: string };
type Found = { id: string; fullName: string; accountNumber: string; facts: BulkFacts };

const HOUR = 3_600_000;
const BATCH = 50;
/** A change nobody moved for this long was cut off (the server restarted): picked up again. */
const STUCK_MS = 2 * 60_000;

export const bulkRef = (n: number) => `CHG-${n}`;
export interface BulkRequest {
  who: BulkWho;
  params: BulkParams;
}

/**
 * Changing many customers at once. Preview (nothing written), confirm (the list is frozen), a
 * second person when there are many or it gives away money, then a worker applies it customer by
 * customer. Each customer is one transaction behind a row lock and a status, so a restart, a retry
 * or a second press never does anything twice, and one failure leaves the others alone.
 */
@Injectable()
export class BulkChangesService {
  private readonly logger = new Logger(BulkChangesService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly billing: BillingService,
    private readonly access: AccessQueueService,
    private readonly customers: CustomersService,
    private readonly control: CustomerControlService,
    private readonly messaging: MessagingService,
    private readonly webhooks: WebhookEvents,
    private readonly reversals: ReversalsService,
    private readonly queue: QueueService,
  ) {}

  // ---------------------------------------------------------------- who and what

  private assertMay(s: StaffPrincipal, action: BulkParams['action']) {
    if (s.support) throw forbidden('NetPort support cannot change many customers at once', 'SUPPORT_NOT_ALLOWED');
    const need = BULK_NEEDS[action];
    if (!s.permissions.has(need)) throw forbidden(`Missing permission: ${need}`, 'MISSING_PERMISSION');
  }

  private async facts(tx: Tx, where: ReturnType<typeof and>, limit: number, lock = false): Promise<Found[]> {
    if (lock) await tx.execute(sql`select id from ${customers} where ${where} for no key update`);
    const rows = await tx
      .select({
        c: customers,
        s: subscriptions,
        p: plans,
        booked: sql<string | null>`(select sc.to_plan_id from subscription_changes sc where sc.subscription_id = ${subscriptions.id} and sc.status = 'scheduled' limit 1)`,
      })
      .from(customers)
      .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .where(where)
      .orderBy(asc(customers.accountNumber))
      .limit(limit);
    return rows.map(({ c, s, p, booked }) => ({
      id: c.id,
      fullName: c.fullName,
      accountNumber: c.accountNumber,
      facts: {
        status: c.status,
        area: c.area,
        suspensionReason: c.suspensionReason,
        suspensionNote: c.suspensionNote,
        suspendedAt: c.suspendedAt,
        phone: c.phone,
        sub: s && p ? { status: s.status, expiresAt: s.expiresAt, plan: this.plan(p), bookedPlanId: booked } : null,
      },
    }));
  }

  private plan(p: typeof plans.$inferSelect): PlanFacts {
    return { id: p.id, name: p.name, kind: p.kind, price: p.price, validity: validityOf(p) };
  }

  private async target(tx: Tx, p: BulkParams): Promise<PlanFacts | null> {
    if (p.action !== 'plan') return null;
    const [row] = await tx.select().from(plans).where(and(eq(plans.id, p.planId), sql`${plans.deletedAt} is null`, eq(plans.isActive, true)));
    return row ? this.plan(row) : null;
  }

  private async look(tx: Tx, tenantId: string, req: BulkRequest) {
    const { who, params } = req;
    const conds = who.ids ? [sql`${customers.deletedAt} is null`, inArray(customers.id, who.ids)] : customerConds(who.filter ?? {});
    if (who.exclude?.length) conds.push(sql`${customers.id} not in (${sql.join(who.exclude.map((x) => sql`${x}::uuid`), sql`, `)})`);
    const found = await this.facts(tx, and(...conds), BULK_MAX + 1);
    if (!found.length) throw unprocessable('BULK_EMPTY', 'These filters find nobody. Choose some customers.');
    if (found.length > BULK_MAX) throw unprocessable('BULK_TOO_MANY', `That is more than ${BULK_MAX} customers. Narrow it down, for example by area or package, and do it in parts.`);
    const target = await this.target(tx, params);
    if (params.action === 'plan' && !target) throw notFound('Package', 'PLAN_NOT_FOUND');
    const now = new Date();
    const rows = found.map((c) => ({ c, v: judge(params, c.facts, target, now) }));
    const change = rows.filter((r): r is { c: Found; v: Extract<Verdict, { after: BulkValues }> } => 'after' in r.v);
    const moneyKes = change.reduce((n, r) => n + r.v.moneyKes, 0);
    const text = params.action === 'message' && params.sms ? `${params.title}: ${params.body}` : null;
    const parts = text ? estimateSmsSegments(text).segments : 0;
    return {
      rows,
      change,
      moneyKes,
      needsApproval: change.length > BULK_ALONE || moneyKes > 0,
      params: params.action === 'plan' ? { ...params, planName: target!.name } : params,
      parts,
      sms: text ? { parts, ...(await this.messaging.smsCost(tenantId, 'broadcast', parts, change.length)) } : null,
      fingerprint: fingerprint(params, change.map((r) => ({ customerId: r.c.id, before: r.v.before }))),
    };
  }

  /** Old and new for every customer, who is left out and why, and what it gives away. Writes nothing. */
  async preview(s: StaffPrincipal, req: BulkRequest) {
    this.assertMay(s, req.params.action);
    return this.db.tx(async (tx) => {
      const l = await this.look(tx, s.tenantId, req);
      return {
        fingerprint: l.fingerprint,
        change: l.change.length,
        skip: l.rows.length - l.change.length,
        moneyKes: l.moneyKes,
        needsApproval: l.needsApproval,
        aloneUpTo: BULK_ALONE,
        sms: l.sms,
        rows: l.rows.map(({ c, v }) => ({
          customerId: c.id,
          fullName: c.fullName,
          accountNumber: c.accountNumber,
          before: v.before,
          after: 'after' in v ? v.after : null,
          moneyKes: 'after' in v ? v.moneyKes : 0,
          skip: 'skip' in v ? v.skip : null,
        })),
      };
    });
  }

  /** Confirmed: the list is frozen as it was shown. Within the limits it starts now; above them it waits for someone else. */
  async create(s: StaffPrincipal, req: BulkRequest & { requestKey: string; reason: string; fingerprint: string }) {
    this.assertMay(s, req.params.action);
    const out = await this.db.tx(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`bulk:${s.tenantId}:${req.requestKey}`}))`);
      const [same] = await tx.select().from(bulkChanges).where(eq(bulkChanges.requestKey, req.requestKey));
      if (same) return { row: same, fresh: false };
      const l = await this.look(tx, s.tenantId, req);
      if (l.fingerprint !== req.fingerprint) throw conflict('BULK_PREVIEW_OLD', 'Some of these customers changed since you looked. Check the new list, then confirm.');
      if (!l.change.length) throw unprocessable('BULK_NOTHING', 'Nothing would change for anybody in this list.');
      if (l.sms) await this.messaging.mustAfford(s.tenantId, 'broadcast', l.parts, l.change.length);
      const now = new Date();
      const [row] = await tx
        .insert(bulkChanges)
        .values({
          tenantId: s.tenantId,
          number: await nextTenantNumber(tx, bulkChanges, s.tenantId, 'bulk'),
          action: req.params.action,
          params: l.params,
          who: req.who,
          requestKey: req.requestKey,
          reason: req.reason,
          status: l.needsApproval ? 'requested' : 'approved',
          changeCount: l.change.length,
          moneyKes: l.moneyKes,
          createdById: s.id,
          createdByName: s.name,
          expiresAt: new Date(now.getTime() + BULK_APPROVAL_HOURS * HOUR),
        })
        .returning();
      await tx.insert(bulkChangeItems).values(
        l.rows.map(({ c, v }) => ({
          tenantId: s.tenantId,
          bulkId: row.id,
          customerId: c.id,
          before: v.before,
          ...('after' in v ? { after: v.after, moneyKes: v.moneyKes, status: 'pending' as const } : { status: 'skipped' as const, note: v.skip }),
        })),
      );
      return { row, fresh: true };
    });
    if (out.fresh) {
      const { row } = out;
      await this.audit.record({
        action: row.status === 'requested' ? 'customers.bulk_requested' : 'customers.bulk_confirmed',
        targetType: 'bulk_change',
        targetId: row.id,
        metadata: { ref: bulkRef(row.number), change: row.action, customers: row.changeCount, moneyKes: row.moneyKes, reason: row.reason },
      });
      if (row.status === 'approved') await this.start(row, 'apply');
    }
    return this.detail(out.row.id);
  }

  // ---------------------------------------------------------------- deciding

  private async load(tx: Tx, id: string): Promise<Row> {
    const [r] = await tx.select().from(bulkChanges).where(eq(bulkChanges.id, id)).for('update');
    if (!r) throw notFound('Change', 'BULK_NOT_FOUND');
    return r;
  }

  async decide(s: StaffPrincipal, id: string, approve: boolean, note?: string) {
    const row = await this.db.tx(async (tx) => {
      const r = await this.load(tx, id);
      this.assertMay(s, r.action);
      if (r.status !== 'requested') throw conflict('BULK_NOT_WAITING', 'This change is no longer waiting for a decision.');
      if (r.expiresAt < new Date()) throw conflict('APPROVAL_EXPIRED', 'This request is older than 3 days. Ask for it again.');
      // The only person at an ISP approves their own, after confirming it is them.
      if (approve) await this.mayApprove(tx, s, r.createdById);
      const [u] = await tx
        .update(bulkChanges)
        .set({ status: approve ? 'approved' : 'rejected', decidedById: s.id, decidedByName: s.name, decidedAt: new Date(), decisionNote: note ?? null, progressAt: new Date() })
        .where(eq(bulkChanges.id, id))
        .returning();
      return u;
    });
    await this.audit.record({ action: approve ? 'customers.bulk_approved' : 'customers.bulk_rejected', targetType: 'bulk_change', targetId: id, metadata: { ref: bulkRef(row.number), customers: row.changeCount, moneyKes: row.moneyKes, note } });
    if (approve) await this.start(row, 'apply');
    return this.detail(id);
  }

  private async mayApprove(tx: Tx, s: StaffPrincipal, requestedById: string | null) {
    try {
      await this.reversals.assertMayApprove(tx, s, requestedById);
    } catch (err) {
      if (err instanceof AppError && (err.getResponse() as { error?: string }).error === 'MAKER_CHECKER') throw forbidden('Someone else must approve your own request', 'MAKER_CHECKER');
      throw err;
    }
  }

  async cancel(s: StaffPrincipal, id: string) {
    const row = await this.db.tx(async (tx) => {
      const r = await this.load(tx, id);
      if (r.createdById !== s.id) throw forbidden('Only the person who asked can withdraw it', 'NOT_YOURS');
      if (r.status !== 'requested') throw conflict('BULK_NOT_WAITING', 'This change is no longer waiting for a decision.');
      await tx.update(bulkChanges).set({ status: 'cancelled', decidedById: s.id, decidedByName: s.name, decidedAt: new Date() }).where(eq(bulkChanges.id, id));
      return r;
    });
    await this.audit.record({ action: 'customers.bulk_cancelled', targetType: 'bulk_change', targetId: id, metadata: { ref: bulkRef(row.number) } });
    return this.detail(id);
  }

  /** Within a day, and only for customers nothing has happened to since. */
  async undo(s: StaffPrincipal, id: string) {
    const { row, fresh } = await this.db.tx(async (tx) => {
      const r = await this.load(tx, id);
      this.assertMay(s, r.action);
      if (r.status === 'undoing' || r.status === 'undone') return { row: r, fresh: false };
      if (r.action === 'message') throw conflict('BULK_NO_UNDO', 'A message that went out cannot be taken back.');
      if (r.status !== 'done' || !r.finishedAt) throw conflict('BULK_NOT_DONE', 'Only a finished change can be undone.');
      if (r.finishedAt.getTime() + BULK_UNDO_HOURS * HOUR < Date.now()) throw conflict('BULK_UNDO_LATE', `A change can be undone for ${BULK_UNDO_HOURS} hours. That time is over.`);
      const [u] = await tx.update(bulkChanges).set({ status: 'undoing', undoById: s.id, undoByName: s.name, progressAt: new Date() }).where(eq(bulkChanges.id, id)).returning();
      return { row: u, fresh: true };
    });
    if (fresh) {
      await this.audit.record({ action: 'customers.bulk_undo', targetType: 'bulk_change', targetId: id, metadata: { ref: bulkRef(row.number) } });
      await this.start(row, 'undo');
    }
    return this.detail(id);
  }

  // ---------------------------------------------------------------- reading

  private dto(r: Row, counts?: Record<string, number>) {
    const late = r.status === 'requested' && r.expiresAt < new Date();
    const undoUntil = r.status === 'done' && r.finishedAt && r.action !== 'message' ? new Date(r.finishedAt.getTime() + BULK_UNDO_HOURS * HOUR) : null;
    return {
      id: r.id,
      ref: bulkRef(r.number),
      action: r.action,
      params: r.params,
      reason: r.reason,
      status: late ? ('expired' as const) : r.status,
      changeCount: r.changeCount,
      moneyKes: r.moneyKes,
      createdById: r.createdById,
      createdBy: r.createdByName,
      createdAt: r.createdAt.toISOString(),
      decidedBy: r.decidedByName,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
      finishedAt: r.finishedAt?.toISOString() ?? null,
      undoUntil: undoUntil && undoUntil > new Date() ? undoUntil.toISOString() : null,
      undoBy: r.undoByName,
      undoneAt: r.undoneAt?.toISOString() ?? null,
      counts: { pending: 0, done: 0, skipped: 0, failed: 0, undone: 0, kept: 0, ...counts },
    };
  }

  private async counts(tx: Tx, ids: string[]): Promise<Map<string, Record<string, number>>> {
    const out = new Map<string, Record<string, number>>();
    if (!ids.length) return out;
    const rows = await tx
      .select({ id: bulkChangeItems.bulkId, status: bulkChangeItems.status, n: sql<number>`count(*)::int` })
      .from(bulkChangeItems)
      .where(inArray(bulkChangeItems.bulkId, ids))
      .groupBy(bulkChangeItems.bulkId, bulkChangeItems.status);
    for (const r of rows) out.set(r.id, { ...out.get(r.id), [r.status]: r.n });
    return out;
  }

  list(q: PageQuery) {
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(bulkChanges);
      const rows = await tx.select().from(bulkChanges).orderBy(desc(bulkChanges.createdAt)).limit(q.limit).offset(offsetOf(q));
      const counts = await this.counts(tx, rows.map((r) => r.id));
      return paged(rows.map((r) => this.dto(r, counts.get(r.id))), total, q);
    });
  }

  detail(id: string) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(bulkChanges).where(eq(bulkChanges.id, id));
      if (!r) throw notFound('Change', 'BULK_NOT_FOUND');
      const items = await tx
        .select({ i: bulkChangeItems, fullName: customers.fullName, accountNumber: customers.accountNumber })
        .from(bulkChangeItems)
        .innerJoin(customers, eq(customers.id, bulkChangeItems.customerId))
        .where(eq(bulkChangeItems.bulkId, id))
        .orderBy(asc(customers.accountNumber));
      return {
        ...this.dto(r, (await this.counts(tx, [id])).get(id)),
        items: items.map(({ i, fullName, accountNumber }) => ({ customerId: i.customerId, fullName, accountNumber, before: i.before, after: i.after, moneyKes: i.moneyKes, status: i.status, note: i.note })),
      };
    });
  }

  // ---------------------------------------------------------------- the worker

  private async start(r: Row, what: 'apply' | 'undo') {
    // If the queue cannot be reached, the sweep below starts it within a few minutes.
    await this.queue
      .add(QUEUES.billing, 'bulk-change', { tenantId: r.tenantId, bulkId: r.id }, { jobId: `bulk-${what}-${r.id}`, attempts: 5, backoff: { type: 'exponential', delay: 10_000 } })
      .catch((err: Error) => this.logger.warn({ bulk: r.id, err: err.message }, 'Could not queue the change; the sweep will start it'));
  }

  /** Every minute: changes that stood still (a restart, a lost job) go on from where they stopped. */
  async sweep(): Promise<number> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ id: bulkChanges.id, tenantId: bulkChanges.tenantId })
        .from(bulkChanges)
        .where(and(inArray(bulkChanges.status, ['approved', 'applying', 'undoing']), lt(bulkChanges.progressAt, new Date(Date.now() - STUCK_MS))))
        .orderBy(asc(bulkChanges.progressAt))
        .limit(20),
    );
    for (const r of rows) await this.process(r.tenantId, r.id);
    return rows.length;
  }

  async process(tenantId: string, id: string) {
    const row = await this.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx
        .update(bulkChanges)
        .set({ status: sql`case when status = 'approved' then 'applying' else status end`, progressAt: new Date() })
        .where(and(eq(bulkChanges.id, id), inArray(bulkChanges.status, ['approved', 'applying', 'undoing'])))
        .returning();
      return r;
    });
    if (!row) return { skipped: true };
    const undo = row.status === 'undoing';
    const from = undo ? ('done' as const) : ('pending' as const);
    const left = () =>
      this.db.withTenant(tenantId, (tx) =>
        tx
          .select({ id: bulkChangeItems.id })
          .from(bulkChangeItems)
          .where(and(eq(bulkChangeItems.bulkId, id), eq(bulkChangeItems.status, from)))
          .limit(BATCH),
      );
    for (let batch = await left(); batch.length; batch = await left()) {
      let did = 0;
      for (const b of batch) if (await this.one(row, b.id, undo)) did++;
      // Every row is held by another worker on the same change: it finishes them.
      if (!did) return { waiting: batch.length };
      await this.db.withTenant(tenantId, (tx) => tx.update(bulkChanges).set({ progressAt: new Date() }).where(eq(bulkChanges.id, id)));
    }
    const [ended] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .update(bulkChanges)
        .set(undo ? { status: 'undone', undoneAt: new Date() } : { status: 'done', finishedAt: new Date() })
        .where(and(eq(bulkChanges.id, id), eq(bulkChanges.status, row.status)))
        .returning(),
    );
    if (!ended) return { skipped: true };
    const counts = (await this.db.withTenant(tenantId, (tx) => this.counts(tx, [id]))).get(id) ?? {};
    await this.audit.record({ tenantId, action: undo ? 'customers.bulk_undone' : 'customers.bulk_done', targetType: 'bulk_change', targetId: id, metadata: { ref: bulkRef(row.number), ...counts } });
    return counts;
  }

  /** One customer, all or nothing. False when somebody else has the row. A fault marks only this customer. */
  private async one(row: Row, itemId: string, undo: boolean): Promise<boolean> {
    const end = (tx: Tx, set: Partial<typeof bulkChangeItems.$inferInsert>) => tx.update(bulkChangeItems).set(set).where(eq(bulkChangeItems.id, itemId));
    try {
      const done = await this.db.withTenant(row.tenantId, async (tx) => {
        const [item] = await tx
          .select()
          .from(bulkChangeItems)
          .where(and(eq(bulkChangeItems.id, itemId), eq(bulkChangeItems.status, undo ? 'done' : 'pending')))
          .for('update', { skipLocked: true });
        if (!item) return null;
        const [c] = await this.facts(tx, and(eq(customers.id, item.customerId), sql`${customers.deletedAt} is null`), 1, true);
        const r = undo ? await this.restore(tx, row, item, c) : await this.apply(tx, row, item, c);
        await end(tx, r);
        return { item, r };
      });
      if (!done) return false;
      const { item, r } = done;
      if (r.status === 'done' || r.status === 'undone') {
        await this.audit.record({
          tenantId: row.tenantId,
          action: undo ? 'customer.bulk_undone' : 'customer.bulk_changed',
          targetType: 'customer',
          targetId: item.customerId,
          metadata: { ref: bulkRef(row.number), change: row.action, from: undo ? item.after : item.before, to: undo ? item.before : (r.after ?? item.after), by: undo ? row.undoByName : row.createdByName, approvedBy: row.decidedByName },
        });
      }
    } catch (err) {
      const known = err instanceof AppError;
      if (!known) this.logger.error({ err, bulk: row.id, item: itemId }, 'One customer in a change failed');
      const note = known ? err.message : 'Something went wrong. Nothing changed for this customer; do this one by hand.';
      // If even this cannot be written the database is away: the job fails and goes on later.
      await this.db.withTenant(row.tenantId, (tx) => end(tx, undo ? { status: 'kept', note } : { status: 'failed', note }));
    }
    return true;
  }

  private async apply(tx: Tx, row: Row, item: Item, c: Found | undefined): Promise<Partial<typeof bulkChangeItems.$inferInsert>> {
    const skip = (note: string) => ({ status: 'skipped' as const, note });
    if (!c) return skip('Customer removed');
    const p = row.params;
    const target = await this.target(tx, p);
    const v = judge(p, c.facts, target);
    if (moved(item.before, v.before)) return skip('Changed since the preview, so left as they are');
    if ('skip' in v) return skip(v.skip);
    const actor: Actor = { id: (row.createdById ?? row.decidedById)!, tenantId: row.tenantId };
    const ref = `${bulkRef(row.number)}: ${row.reason}`;
    let after = v.after;
    if (p.action === 'area') {
      const [u] = await tx.update(customers).set({ area: p.area.trim() }).where(eq(customers.id, c.id)).returning();
      await this.webhooks.emit(tx, row.tenantId, 'customer.updated', { ...webhookCustomer(u), changed: ['area'] });
    } else if (p.action === 'message') {
      // The dedupe key makes a second run send nothing.
      await this.messaging.notifyCustomer({
        tenantId: row.tenantId,
        customerId: c.id,
        type: 'system',
        title: p.title,
        body: p.body,
        href: '/app',
        dedupeKey: `bulk:${row.id}:${c.id}`,
        inApp: p.inApp,
        smsTo: p.sms ? c.facts.phone : null,
        respectPrefs: false,
        messageClass: 'broadcast',
      });
    } else if (p.action === 'suspend') {
      const r = await this.customers.setStatus(actor, c.id, 'suspended', ref, p.why);
      after = { ...after, suspendedAt: r.suspension?.at ?? null };
    } else if (p.action === 'reactivate') {
      await this.customers.setStatus(actor, c.id, 'active', ref);
    } else {
      const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, c.id)).for('update');
      if (p.action === 'expiry') {
        const from = sub.expiresAt && sub.expiresAt > new Date() ? sub.expiresAt : new Date();
        const to = new Date(v.after.expiresAt!);
        const e = await this.control.addTime(tx, sub, { to, seconds: Math.round((to.getTime() - from.getTime()) / 1000) }, { reason: 'goodwill', note: ref, actorId: actor.id });
        after = { ...after, extensionId: e.extensionId };
      } else {
        after = { ...after, changeId: await this.movePlan(tx, row, sub, target!.id, p.when) };
      }
    }
    return { status: 'done', after, moneyKes: v.moneyKes, doneAt: new Date(), note: null };
  }

  /** Paid days stay as they are. The unpaid bill for the old package goes, so the next one has the new price. */
  private async movePlan(tx: Tx, row: Row, sub: typeof subscriptions.$inferSelect, planId: string, when: 'now' | 'next_renewal'): Promise<string> {
    await this.dropOpenBills(tx, sub.customerId);
    const now = new Date();
    const live = sub.status === 'active' && !!sub.expiresAt && sub.expiresAt > now;
    const later = live && when === 'next_renewal';
    if (!later) await tx.update(subscriptions).set({ planId }).where(eq(subscriptions.id, sub.id));
    const [ch] = await tx
      .insert(subscriptionChanges)
      .values({
        tenantId: sub.tenantId,
        subscriptionId: sub.id,
        customerId: sub.customerId,
        fromPlanId: sub.planId,
        toPlanId: planId,
        mode: later ? 'scheduled' : 'upgrade_now',
        status: later ? 'scheduled' : 'applied',
        effectiveAt: later ? sub.expiresAt! : now,
        appliedAt: later ? null : now,
        note: `${bulkRef(row.number)}: ${row.reason}`,
      })
      .returning({ id: subscriptionChanges.id });
    if (live && !later) await this.access.queueCustomerProfile(tx, sub.tenantId, sub.customerId, `bulk:${row.id}`, { type: 'staff', id: row.createdById });
    return ch.id;
  }

  private async dropOpenBills(tx: Tx, customerId: string) {
    for (const inv of await this.billing.openInvoices(tx, customerId)) if (inv.planId && inv.kind !== 'manual') await this.billing.voidInvoice(tx, inv.id);
  }

  /** Puts one customer back, unless something happened to them since. */
  private async restore(tx: Tx, row: Row, item: Item, c: Found | undefined): Promise<Partial<typeof bulkChangeItems.$inferInsert>> {
    const keep = (note: string) => ({ status: 'kept' as const, note });
    const undone = { status: 'undone' as const, note: null };
    if (!c) return keep('Customer removed');
    const before = item.before;
    const after = item.after ?? {};
    const since = item.doneAt ?? row.createdAt;
    if (row.action === 'area') {
      if ((c.facts.area ?? '') !== (after.area ?? '')) return keep('Their area was changed again since');
      const [u] = await tx.update(customers).set({ area: before.area ?? null }).where(eq(customers.id, c.id)).returning();
      await this.webhooks.emit(tx, row.tenantId, 'customer.updated', { ...webhookCustomer(u), changed: ['area'] });
      return undone;
    }
    const [paid] = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.customerId, c.id), gt(payments.creditedAt, since)))
      .limit(1);
    if (paid) return keep('They paid since');
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, c.id)).for('update');
    const actor: Actor = { id: row.undoById!, tenantId: row.tenantId };
    const key = `bulkundo:${row.id}`;
    const by = { type: 'staff' as const, id: row.undoById };
    const same = (a: Date | null | undefined, b: string | null | undefined) => (a?.toISOString() ?? null) === (b ?? null);
    const ended = !before.expiresAt || new Date(before.expiresAt) <= new Date();

    if (row.action === 'suspend') {
      if (c.facts.status !== 'suspended' || c.facts.suspensionReason !== after.suspensionReason || !same(c.facts.suspendedAt, after.suspendedAt)) return keep('Their status was changed again since');
      if (ended && before.subStatus !== 'paused') {
        // They had no paid time before either: back to that, still offline.
        await tx.update(customers).set({ status: before.status!, suspensionReason: null, suspensionNote: null, suspendedAt: null }).where(eq(customers.id, c.id));
        if (sub && before.subStatus) await tx.update(subscriptions).set({ status: before.subStatus as typeof sub.status }).where(eq(subscriptions.id, sub.id));
      } else await this.customers.setStatus(actor, c.id, 'active', `Undid ${bulkRef(row.number)}`);
      return undone;
    }
    if (row.action === 'reactivate') {
      if (c.facts.status !== 'active') return keep('Their status was changed again since');
      await this.customers.setStatus(actor, c.id, 'suspended', before.suspensionNote ?? undefined, before.suspensionReason ?? 'other');
      return undone;
    }
    if (!sub) return keep('They have no package any more');
    if (row.action === 'expiry') {
      if (!same(sub.expiresAt, after.expiresAt)) return keep('Their expiry date was changed again since');
      await tx
        .update(subscriptions)
        .set({ expiresAt: before.expiresAt ? new Date(before.expiresAt) : null, status: before.subStatus as typeof sub.status })
        .where(eq(subscriptions.id, sub.id));
      // Given time is a money record: it is never erased, a line that takes it back is added.
      const [gave] = after.extensionId ? await tx.select({ seconds: serviceExtensions.seconds }).from(serviceExtensions).where(eq(serviceExtensions.id, after.extensionId)) : [];
      if (gave) {
        await tx.insert(serviceExtensions).values({ tenantId: row.tenantId, customerId: c.id, subscriptionId: sub.id, fromExpiresAt: sub.expiresAt, toExpiresAt: before.expiresAt ? new Date(before.expiresAt) : new Date(), seconds: -gave.seconds, reason: 'correction', note: `Undid ${bulkRef(row.number)}`, createdById: row.undoById });
      }
      if (ended && c.facts.status === 'active') {
        await tx.update(customers).set({ status: before.status! }).where(eq(customers.id, c.id));
        await this.access.queueCustomerAccess(tx, row.tenantId, c.id, 'suspend', key, by);
      }
      return undone;
    }
    // Package: cancel the booking, or move back.
    const [change] = after.changeId ? await tx.select().from(subscriptionChanges).where(eq(subscriptionChanges.id, after.changeId)).for('update') : [];
    const now = new Date();
    if (change?.status === 'scheduled') {
      await tx.update(subscriptionChanges).set({ status: 'cancelled', cancelledAt: now, note: `Undid ${bulkRef(row.number)}` }).where(eq(subscriptionChanges.id, change.id));
    } else {
      if (change?.status !== 'applied' || sub.planId !== after.planId || c.facts.sub?.bookedPlanId) return keep('Their package was changed again since');
      await tx.update(subscriptions).set({ planId: before.planId! }).where(eq(subscriptions.id, sub.id));
      await tx.insert(subscriptionChanges).values({ tenantId: sub.tenantId, subscriptionId: sub.id, customerId: c.id, fromPlanId: sub.planId, toPlanId: before.planId!, mode: 'upgrade_now', status: 'applied', effectiveAt: now, appliedAt: now, note: `Undid ${bulkRef(row.number)}` });
      if (sub.status === 'active') await this.access.queueCustomerProfile(tx, row.tenantId, c.id, key, by);
    }
    await this.dropOpenBills(tx, c.id);
    return undone;
  }
}
