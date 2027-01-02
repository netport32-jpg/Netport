import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, ilike, inArray, isNull, or } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { BillingService } from '../billing/billing.service';
import { PauseService } from '../billing/pause.service';
import { conflict, isUniqueViolation, notFound, unprocessable } from '../common/errors';
import { plausiblePoint } from '../common/geo';
import { nextTenantNumber } from '../common/numbering';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { realPhone } from '../customers/deleted-phone';
import { MAX_ACCURACY_M, seesHomes } from '../customers/customer-location.service';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customerCredits,
  customers,
  DEFAULT_CONNECTION_PREFS,
  houseMoves,
  invoices,
  jobs,
  OPEN_MOVE_STATUSES,
  plans,
  staffUsers,
  subscriptions,
  tenants,
  tenantBranding,
  tenantSettings,
  type MoveStatus,
} from '../database/schema';
import { jobRef } from '../jobs/job-rules';
import { JobsService, type JobRow } from '../jobs/jobs.service';
import { likePattern } from '../marketing/segments';
import { MessagingService } from '../messaging/messaging.service';
import { ispName } from '../tenancy/isp-name';
import { tenantUrl } from '../tenancy/portal-url';
import { searchTerms } from './connection-rules';
import { moveRef, moveRefund, refundKey } from './move-rules';

type MoveRow = typeof houseMoves.$inferSelect;

export interface MoveInput {
  area: string;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  moveDate: string;
  phone: string;
  notes?: string | null;
}
export interface MoveBooking {
  assigneeId?: string | null;
  scheduledStart?: Date | null;
  scheduledEnd?: Date | null;
  notes?: string | null;
}

const DAY = 86_400_000;
/** A closed move stays on the customer's screen this long. */
const SHOW_CLOSED_MS = 14 * DAY;
/** When an agreed fee counts as late. */
const FEE_DUE_DAYS = 14;

const kes = (n: number) => `KES ${n.toLocaleString('en-KE')}`;
const gone = () => notFound('Move', 'MOVE_NOT_FOUND');
const isOpen = (s: MoveStatus) => (OPEN_MOVE_STATUSES as readonly MoveStatus[]).includes(s);

/**
 * Moving house. The customer asks in the app; the ISP says whether it covers the place and what the
 * move costs; the customer agrees before a visit is booked. The address changes only when the
 * technician finishes the job, so the old home keeps working and is found until then.
 * Locks are taken job, customer, move, in that order, here and when a job ends.
 */
@Injectable()
export class MovesService implements OnModuleInit {
  private readonly logger = new Logger(MovesService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly pauses: PauseService,
    private readonly jobsSvc: JobsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.jobsSvc.subscribe({
      onDone: async (tx, job) => {
        if (job.type === 'relocation') await this.finish(tx, job);
      },
      onCancelled: async (tx, job) => {
        if (job.type === 'relocation') await this.visitCancelled(tx, job);
      },
    });
  }

  // ---------------------------------------------------------------- reading and locking

  private async lock(tx: Tx, id: string, customerId?: string): Promise<MoveRow> {
    const [seen] = await tx.select({ customerId: houseMoves.customerId }).from(houseMoves).where(eq(houseMoves.id, id));
    if (!seen || (customerId && seen.customerId !== customerId)) throw gone();
    await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, seen.customerId)).for('no key update');
    const [m] = await tx.select().from(houseMoves).where(eq(houseMoves.id, id)).for('update');
    if (!m) throw gone();
    return m;
  }

  private async refundRule(tx: Tx, tenantId: string): Promise<number> {
    const [s] = await tx.select({ prefs: tenantSettings.connectionPrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return { ...DEFAULT_CONNECTION_PREFS, ...s?.prefs }.moveRefundPercent;
  }

  private base(tx: Tx) {
    return tx
      .select({ m: houseMoves, c: customers, invoice: { status: invoices.status }, job: jobs, technician: staffUsers.fullName, plan: plans.name, sub: { status: subscriptions.status, expiresAt: subscriptions.expiresAt, pausedUntil: subscriptions.pausedUntil } })
      .from(houseMoves)
      .innerJoin(customers, eq(customers.id, houseMoves.customerId))
      .leftJoin(invoices, eq(invoices.id, houseMoves.invoiceId))
      .leftJoin(jobs, eq(jobs.id, houseMoves.jobId))
      .leftJoin(staffUsers, eq(staffUsers.id, jobs.assigneeId))
      .leftJoin(subscriptions, eq(subscriptions.customerId, houseMoves.customerId))
      .leftJoin(plans, eq(plans.id, subscriptions.planId));
  }

  private common(r: Awaited<ReturnType<MovesService['row']>>) {
    const { m, job } = r;
    return {
      id: m.id,
      ref: moveRef(m.number),
      status: m.status,
      area: m.area,
      address: m.address,
      moveDate: m.moveDate,
      phone: m.phone,
      notes: m.notes,
      feeKes: m.feeKes,
      feePaid: r.invoice?.status === 'paid',
      refundPercent: m.refundPercent,
      refundedKes: m.refundedKes,
      offerNote: m.offerNote,
      visitStart: job?.scheduledStart?.toISOString() ?? null,
      visitEnd: job?.scheduledEnd?.toISOString() ?? null,
      /** Once the technician is on the way, the job itself has to end first. */
      canCancel: isOpen(m.status) && (!job || job.status === 'open' || job.status === 'scheduled' || job.status === 'cancelled'),
      closeReason: m.closeReason,
      closedBy: m.closedBy,
      createdAt: m.createdAt.toISOString(),
      answeredAt: m.answeredAt?.toISOString() ?? null,
      acceptedAt: m.acceptedAt?.toISOString() ?? null,
      bookedAt: m.bookedAt?.toISOString() ?? null,
      doneAt: m.doneAt?.toISOString() ?? null,
      closedAt: m.closedAt?.toISOString() ?? null,
    };
  }

  private async row(tx: Tx, id: string) {
    const [r] = await this.base(tx).where(eq(houseMoves.id, id));
    if (!r) throw gone();
    return r;
  }

  private toStaff(r: Awaited<ReturnType<MovesService['row']>>, staff: StaffPrincipal) {
    const { m, c, job } = r;
    const home = seesHomes(staff);
    const before = m.status === 'done' ? { area: m.oldArea, address: m.oldAddress } : { area: c.area, address: c.address };
    return {
      ...this.common(r),
      customer: { id: c.id, fullName: c.fullName, phone: realPhone(c.phone) ?? '', accountNumber: c.accountNumber },
      from: before,
      lat: home ? m.lat : null,
      lng: home ? m.lng : null,
      accuracyM: home ? m.accuracyM : null,
      hasPin: m.lat != null,
      plan: r.plan,
      planStatus: r.sub?.status ?? null,
      expiresAt: r.sub?.expiresAt?.toISOString() ?? null,
      pausedUntil: m.pausedAt && r.sub?.status === 'paused' ? (r.sub.pausedUntil?.toISOString() ?? null) : null,
      jobId: m.jobId,
      jobRef: job ? jobRef(job.number) : null,
      jobStatus: job?.status ?? null,
      technicianName: r.technician,
    };
  }

  // ---------------------------------------------------------------- the customer's side

  /** The move in hand, or the last one for a while after it ended, and what cancelling gives back. */
  async mine(sub: SubscriberPrincipal) {
    return this.db.tx(async (tx) => {
      const [r] = await this.base(tx)
        .where(and(eq(houseMoves.customerId, sub.id), or(inArray(houseMoves.status, [...OPEN_MOVE_STATUSES]), gt(houseMoves.closedAt, new Date(Date.now() - SHOW_CLOSED_MS)))))
        .orderBy(desc(houseMoves.createdAt))
        .limit(1);
      if (!r) return { move: null };
      return { move: { ...this.common(r), invoiceId: r.invoice?.status === 'open' ? r.m.invoiceId : null, technician: r.job?.assigneeId ? r.technician : null, hasPin: r.m.lat != null } };
    });
  }

  async ask(sub: SubscriberPrincipal, b: MoveInput) {
    const made = await this.db
      .tx(async (tx) => {
        const [c] = await tx.select().from(customers).where(eq(customers.id, sub.id)).for('no key update');
        if (!c || c.deletedAt) throw notFound('Account', 'ACCOUNT_NOT_FOUND');
        const [open] = await tx.select({ id: houseMoves.id }).from(houseMoves).where(and(eq(houseMoves.customerId, sub.id), inArray(houseMoves.status, [...OPEN_MOVE_STATUSES])));
        if (open) throw conflict('MOVE_OPEN', 'You already have a move in progress. Cancel it first to ask again.');
        const pin = b.lat != null && b.lng != null ? { lat: b.lat, lng: b.lng, accuracyM: b.accuracyM == null ? null : Math.round(b.accuracyM) } : null;
        if (pin && !plausiblePoint(pin.lat, pin.lng)) throw unprocessable('LOCATION_IMPLAUSIBLE', 'That location looks wrong. Try again with GPS on.');
        const [m] = await tx
          .insert(houseMoves)
          .values({
            tenantId: sub.tenantId,
            number: await nextTenantNumber(tx, houseMoves, sub.tenantId, 'house-move'),
            customerId: sub.id,
            area: b.area,
            address: b.address || null,
            ...(pin ?? {}),
            moveDate: b.moveDate,
            phone: b.phone,
            notes: b.notes || null,
            refundPercent: await this.refundRule(tx, sub.tenantId),
          })
          .returning();
        return { m, name: c.fullName };
      })
      .catch((err) => {
        if (isUniqueViolation(err)) throw conflict('MOVE_OPEN', 'You already have a move in progress. Cancel it first to ask again.');
        throw err;
      });
    await this.audit.record({ action: 'house_move.asked', targetType: 'house_move', targetId: made.m.id, metadata: { ref: moveRef(made.m.number), customerId: sub.id } });
    await this.tellIsp(made.m, `Moving house: ${made.name} (${moveRef(made.m.number)})`, `${made.name} is moving and wants to keep your internet.\n\nNew place: ${made.m.area}\nDay: ${made.m.moveDate}\nPhone: ${made.m.phone}\n\nSay whether you cover it:`);
    return this.mine(sub);
  }

  /** The customer agrees to the price they were shown. Agreeing twice is agreeing once. */
  async accept(sub: SubscriberPrincipal, id: string, feeKes: number) {
    await this.db.tx(async (tx) => {
      const m = await this.lock(tx, id, sub.id);
      if (m.status === 'accepted' || m.status === 'booked') return;
      if (m.status !== 'offered') throw conflict('MOVE_STATUS', isOpen(m.status) ? 'Your provider has not answered yet.' : 'This move is closed. Ask again if you still want to move.');
      if (m.feeKes !== feeKes) throw conflict('MOVE_FEE_CHANGED', `The price changed to ${kes(m.feeKes ?? 0)}. Look again before you agree.`);
      const now = new Date();
      let invoiceId: string | null = null;
      if (feeKes > 0) {
        const [inv] = await tx
          .insert(invoices)
          .values({
            tenantId: m.tenantId,
            customerId: m.customerId,
            number: await this.billing.nextInvoiceNumber(tx, m.tenantId),
            kind: 'manual',
            subtotal: feeKes,
            amount: feeKes,
            periodDays: 0,
            description: `Moving house to ${m.area} (${moveRef(m.number)})`,
            dueAt: new Date(now.getTime() + FEE_DUE_DAYS * DAY),
          })
          .returning({ id: invoices.id });
        invoiceId = inv.id;
      }
      await tx.update(houseMoves).set({ status: 'accepted', acceptedAt: now, invoiceId }).where(eq(houseMoves.id, id));
      // Money already on the account pays it, like any other bill.
      if (invoiceId) await this.billing.settle(tx, m.tenantId, m.customerId, { nextPeriod: 'never' });
    });
    await this.audit.record({ action: 'house_move.accepted', targetType: 'house_move', targetId: id, metadata: { feeKes } });
    return this.mine(sub);
  }

  async cancelMine(sub: SubscriberPrincipal, id: string) {
    const { m, refunded, changed } = await this.close(id, { by: 'customer', reason: null, full: false, customerId: sub.id });
    if (changed) {
      await this.audit.record({ action: 'house_move.cancelled', targetType: 'house_move', targetId: id, metadata: { by: 'customer', refunded } });
      if (m.status !== 'new') await this.tellIsp(m, `Move cancelled by the customer (${moveRef(m.number)})`, `The customer cancelled their move to ${m.area}.${refunded ? ` ${kes(refunded)} went back to their account.` : ''}\n\nSee it here:`);
    }
    return this.mine(sub);
  }

  // ---------------------------------------------------------------- the ISP's side

  async list(staff: StaffPrincipal, q: PageQuery & { status: 'open' | 'all' | MoveStatus; search?: string }) {
    return this.db.tx(async (tx) => {
      const t = q.search ? searchTerms(q.search) : null;
      const like = q.search ? likePattern(q.search) : '';
      const where = and(
        q.status === 'all' ? undefined : q.status === 'open' ? inArray(houseMoves.status, [...OPEN_MOVE_STATUSES]) : eq(houseMoves.status, q.status),
        q.search
          ? or(ilike(customers.fullName, like), ilike(customers.accountNumber, like), ilike(houseMoves.area, like), t?.phone ? ilike(houseMoves.phone, `%${t.phone}%`) : undefined, t?.number ? eq(houseMoves.number, t.number) : undefined)
          : undefined,
      );
      const rows = await this.base(tx).where(where).orderBy(q.status === 'open' ? asc(houseMoves.createdAt) : desc(houseMoves.createdAt)).limit(q.limit).offset(offsetOf(q));
      const [{ n }] = await tx.select({ n: count() }).from(houseMoves).innerJoin(customers, eq(customers.id, houseMoves.customerId)).where(where);
      return paged(rows.map((r) => this.toStaff(r, staff)), n, q);
    });
  }

  get(staff: StaffPrincipal, id: string) {
    return this.db.tx(async (tx) => this.toStaff(await this.row(tx, id), staff));
  }

  /** Covered: with a fee the customer must agree to, or free, which needs no answer. */
  async offer(staff: StaffPrincipal, id: string, b: { feeKes: number; note?: string | null }) {
    const m = await this.db.tx(async (tx) => {
      const was = await this.lock(tx, id);
      if (was.status !== 'new' && was.status !== 'offered') throw conflict('MOVE_STATUS', isOpen(was.status) ? 'The customer has already agreed. Cancel the move to change the price.' : 'This move is closed.');
      const now = new Date();
      const free = b.feeKes === 0;
      const [m] = await tx
        .update(houseMoves)
        .set({
          status: free ? 'accepted' : 'offered',
          feeKes: b.feeKes,
          offerNote: b.note || null,
          refundPercent: await this.refundRule(tx, was.tenantId),
          answeredAt: now,
          answeredById: staff.support ? null : staff.id,
          acceptedAt: free ? now : null,
        })
        .where(eq(houseMoves.id, id))
        .returning();
      return m;
    });
    await this.tellCustomer(
      m,
      `offer:${m.feeKes}:${m.answeredAt!.getTime()}`,
      b.feeKes === 0 ? 'We can move you' : 'Your move: please agree to the price',
      b.feeKes === 0 ? `We cover ${m.area} and the move is free. We will tell you when we are coming.` : `We cover ${m.area}. Moving your internet costs ${kes(b.feeKes)}. Open the app to agree, then we book the visit.`,
    );
    return this.get(staff, id);
  }

  async notCovered(staff: StaffPrincipal, id: string, note?: string) {
    const { m, changed } = await this.close(id, { by: 'staff', reason: note || null, full: true, to: 'not_covered', from: ['new', 'offered'] });
    if (changed) await this.tellCustomer(m, 'not-covered', 'We do not reach your new place yet', `Sorry, we do not cover ${m.area} yet. Your internet at your current home stays as it is.`);
    return this.get(staff, id);
  }

  async cancel(staff: StaffPrincipal, id: string, b: { reason: string; customerAsked: boolean }) {
    const { m, refunded, changed } = await this.close(id, { by: 'staff', reason: b.reason, full: !b.customerAsked });
    if (changed) await this.tellCustomer(m, 'cancelled', 'Your move was cancelled', `Your move to ${m.area} was cancelled.${refunded ? ` ${kes(refunded)} is back on your account.` : ''} Your internet at your current home stays as it is.`);
    return this.get(staff, id);
  }

  /** One relocation job. Pressed twice, the second press shows the first booking. */
  async book(staff: StaffPrincipal, id: string, b: MoveBooking) {
    const job = await this.db.tx(async (tx) => {
      const m = await this.lock(tx, id);
      if (m.status === 'booked') return null;
      if (m.status !== 'accepted') throw conflict('MOVE_NOT_AGREED', isOpen(m.status) ? 'The customer must agree to the price before a visit is booked.' : 'This move is closed.');
      const [c] = await tx.select().from(customers).where(eq(customers.id, m.customerId));
      if (!c || c.deletedAt) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const old = [c.address, c.area].filter(Boolean).join(', ');
      const facts = [
        b.notes,
        old && `From: ${old}`,
        `To: ${[m.address, m.area].filter(Boolean).join(', ')}`,
        `Moving on: ${m.moveDate}`,
        m.phone !== c.phone && `Call for the move: ${m.phone}`,
        m.notes && `Customer wrote: ${m.notes}`,
        `From ${moveRef(m.number)}`,
      ];
      const job = await this.jobsSvc.createIn(tx, staff, {
        type: 'relocation',
        title: `Moving house: ${c.fullName}`.slice(0, 160),
        description: facts.filter(Boolean).join('\n'),
        customerId: m.customerId,
        assigneeId: b.assigneeId ?? null,
        address: [m.address, m.area].filter(Boolean).join(', '),
        scheduledStart: b.scheduledStart ?? null,
        scheduledEnd: b.scheduledEnd ?? null,
      });
      await tx.update(houseMoves).set({ status: 'booked', jobId: job.id, bookedAt: new Date() }).where(eq(houseMoves.id, id));
      return job;
    });
    if (job) {
      await this.audit.record({ action: 'house_move.booked', targetType: 'house_move', targetId: id, metadata: { job: jobRef(job.number) } });
      await this.jobsSvc.announce(job).catch((err: Error) => this.logger.error({ move: id, err: err.message }, 'Technician not told about the move'));
      const m = await this.db.tx((tx) => this.row(tx, id));
      const day = job.scheduledStart ? ` for ${job.scheduledStart.toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : '';
      await this.tellCustomer(m.m, `booked:${job.id}`, 'Your move is booked', `We have booked your move to ${m.m.area}${day}. Your internet keeps working at your current home until then.`);
    }
    return this.get(staff, id);
  }

  /** The move takes the line down for some days: the plan waits, and starts again when the move ends. */
  async pause(staff: StaffPrincipal, id: string, days: number) {
    const m = await this.db.tx((tx) => this.lock(tx, id));
    if (m.status !== 'accepted' && m.status !== 'booked') throw conflict('MOVE_STATUS', 'Pause the plan once the customer has agreed to the move.');
    await this.pauses.pause(m.tenantId, m.customerId, days, { type: 'staff', id: staff.support ? null : staff.id });
    await this.db.tx((tx) => tx.update(houseMoves).set({ pausedAt: new Date() }).where(eq(houseMoves.id, id)));
    return this.get(staff, id);
  }

  // ---------------------------------------------------------------- ending a move

  /** Cancelled or not covered: the visit goes, an unpaid fee is withdrawn, a paid one comes back by the rule. */
  private async close(id: string, o: { by: 'customer' | 'staff'; reason: string | null; full: boolean; to?: 'cancelled' | 'not_covered'; from?: MoveStatus[]; customerId?: string }) {
    const to = o.to ?? 'cancelled';
    return this.db.tx(async (tx) => {
      const [seen] = await tx.select({ jobId: houseMoves.jobId, customerId: houseMoves.customerId }).from(houseMoves).where(eq(houseMoves.id, id));
      if (!seen || (o.customerId && seen.customerId !== o.customerId)) throw gone();
      if (seen.jobId) await this.jobsSvc.cancelUnneededIn(tx, seen.jobId, 'The move was cancelled.');
      const m = await this.lock(tx, id, o.customerId);
      if (m.status === to) return { m, refunded: m.refundedKes, changed: false };
      if (!isOpen(m.status) || (o.from && !o.from.includes(m.status))) throw conflict('MOVE_STATUS', isOpen(m.status) ? 'The customer has already agreed. Cancel the move instead.' : 'This move is already closed.');
      if (m.jobId !== seen.jobId) throw conflict('MOVE_CHANGED', 'This move just changed. Open it again.');
      if (m.jobId) {
        const [j] = await tx.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, m.jobId));
        if (j && j.status !== 'cancelled') throw conflict('MOVE_STARTED', o.by === 'customer' ? 'The technician is already on the way. Call us to stop the move.' : 'The technician has started. Cancel the job first.');
      }
      let refunded = 0;
      if (m.invoiceId) {
        const [inv] = await tx.select({ status: invoices.status, amount: invoices.amount }).from(invoices).where(eq(invoices.id, m.invoiceId));
        if (inv?.status === 'open') await this.billing.voidInvoice(tx, m.invoiceId);
        refunded = moveRefund(inv?.status === 'paid' ? inv.amount : 0, o.full ? 100 : m.refundPercent);
        if (refunded > 0) {
          // The key makes a second refund of the same move impossible, whatever calls this.
          await tx.insert(customerCredits).values({ tenantId: m.tenantId, customerId: m.customerId, amount: refunded, kind: 'adjustment', invoiceId: m.invoiceId, requestKey: refundKey(m.id), note: `Move ${moveRef(m.number)} cancelled` });
        }
      }
      const now = new Date();
      await tx.update(houseMoves).set({ status: to, closedAt: now, closedBy: o.by, closeReason: o.reason, refundedKes: refunded }).where(eq(houseMoves.id, id));
      if (m.pausedAt) await this.pauses.resumeIn(tx, m.tenantId, m.customerId, { type: 'system', id: null }, now);
      // Money that waited behind the fee can now do what it was for.
      if (m.invoiceId) await this.billing.settle(tx, m.tenantId, m.customerId, { nextPeriod: 'unless_paused' });
      return { m, refunded, changed: true };
    });
  }

  /** The technician finished: now, and only now, the customer lives at the new place. */
  private async finish(tx: Tx, job: Pick<JobRow, 'id' | 'arrivedAt'>): Promise<void> {
    const [seen] = await tx.select({ id: houseMoves.id }).from(houseMoves).where(and(eq(houseMoves.jobId, job.id), eq(houseMoves.status, 'booked')));
    if (!seen) return;
    const m = await this.lock(tx, seen.id);
    if (m.status !== 'booked') return;
    const [c] = await tx.select().from(customers).where(eq(customers.id, m.customerId));
    const now = new Date();
    // A point the technician saved while standing there is better than the one sent from a phone before.
    const savedThere = !!c.locatedAt && !!job.arrivedAt && c.locatedAt >= job.arrivedAt;
    const pin = m.lat != null && m.lng != null && (m.accuracyM ?? 0) <= MAX_ACCURACY_M;
    await tx
      .update(customers)
      .set({
        area: m.area,
        address: m.address,
        ...(savedThere
          ? {}
          : {
              latitude: pin ? m.lat : null,
              longitude: pin ? m.lng : null,
              locationAccuracyM: pin ? m.accuracyM : null,
              locationSource: pin ? ('customer' as const) : null,
              locatedAt: pin ? m.createdAt : null,
              // The pole or splitter that served the old home.
              mapNodeId: null,
            }),
      })
      .where(eq(customers.id, m.customerId));
    await tx.update(houseMoves).set({ status: 'done', doneAt: now, closedAt: now, closedBy: 'staff', oldArea: c.area, oldAddress: c.address }).where(eq(houseMoves.id, m.id));
    if (m.pausedAt) await this.pauses.resumeIn(tx, m.tenantId, m.customerId, { type: 'system', id: null }, now);
  }

  /** Only the visit was cancelled: the move waits for another one, and the customer's yes still stands. */
  private async visitCancelled(tx: Tx, job: Pick<JobRow, 'id'>): Promise<void> {
    await tx.update(houseMoves).set({ status: 'accepted', jobId: null, bookedAt: null }).where(and(eq(houseMoves.jobId, job.id), eq(houseMoves.status, 'booked')));
  }

  /** Every few minutes: a job that ended while its move could not be updated. */
  async catchUp(): Promise<number> {
    const late = await this.db.asSystem((tx) =>
      tx
        .select({ tenantId: houseMoves.tenantId, job: jobs })
        .from(houseMoves)
        .innerJoin(jobs, eq(jobs.id, houseMoves.jobId))
        .where(and(eq(houseMoves.status, 'booked'), inArray(jobs.status, ['done', 'cancelled'])))
        .limit(200),
    );
    for (const { tenantId, job } of late) {
      await this.db
        .withTenant(tenantId, (tx) => (job.status === 'done' ? this.finish(tx, job) : this.visitCancelled(tx, job)))
        .catch((err: Error) => this.logger.error({ job: job.id, err: err.message }, 'Move not finished'));
    }
    return late.length;
  }

  // ---------------------------------------------------------------- messages

  /** A message never undoes what is already saved. */
  private async tellCustomer(m: MoveRow, key: string, title: string, body: string) {
    try {
      const info = await this.db.withTenant(m.tenantId, async (tx) => {
        const [c] = await tx.select({ phone: customers.phone }).from(customers).where(and(eq(customers.id, m.customerId), isNull(customers.deletedAt)));
        return { phone: realPhone(c?.phone), isp: await ispName(tx, m.tenantId) };
      });
      await this.messaging.notifyCustomer({
        tenantId: m.tenantId,
        customerId: m.customerId,
        type: 'system',
        title,
        body,
        href: '/app/moving',
        dedupeKey: `move:${m.id}:${key}`,
        smsTo: info.phone,
        smsBody: `${info.isp}: ${body}`,
        respectPrefs: false,
        messageClass: 'lifecycle',
      });
    } catch (err) {
      this.logger.error({ move: m.id, err: (err as Error).message }, 'Move notice failed');
    }
  }

  private async tellIsp(m: MoveRow, subject: string, text: string) {
    try {
      const info = await this.db.withTenant(m.tenantId, async (tx) => {
        const [t] = await tx.select({ slug: tenants.slug, owner: tenants.ownerEmail }).from(tenants).where(eq(tenants.id, m.tenantId));
        const [b] = await tx.select({ email: tenantBranding.supportEmail }).from(tenantBranding).where(eq(tenantBranding.tenantId, m.tenantId));
        return { slug: t.slug, to: [...new Set([t.owner, b?.email].filter((e): e is string => !!e).map((e) => e.toLowerCase()))] };
      });
      for (const to of info.to) {
        await this.messaging.queueEmail({ to, subject, text: `${text} ${tenantUrl(info.slug, `/admin/requests?stage=moves&move=${m.id}`)}` }, `move:${m.id}:${m.status}:${subject.length}:${to}`, { tenantId: m.tenantId, messageClass: 'staff', urgent: true });
      }
    } catch (err) {
      this.logger.error({ move: m.id, err: (err as Error).message }, 'ISP not told about a move');
    }
  }
}

