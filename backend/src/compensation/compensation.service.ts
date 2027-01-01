import { EntitlementsService } from '../entitlements/entitlements.service';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/errors';
import { nextTenantNumber } from '../common/numbering';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { CustomerControlService } from '../customers/control/customer-control.service';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  compensationGrants,
  compensationRuns,
  customerCredits,
  customers,
  DEFAULT_OUTAGE_CREDIT_POLICY,
  incidents,
  plans,
  staffUsers,
  subscriptions,
  tenantSettings,
  type CompensationFilters,
  type CompensationGrant,
  type CompensationStatus,
  type OutageCreditPolicy,
} from '../database/schema';
import { incidentRef } from '../incidents/incident-rules';
import { IncidentsService, type IncidentRow } from '../incidents/incidents.service';
import { chunk } from '../marketing/segments';
import { quietHoursEnd } from '../common/quiet-hours';
import { reminderPrefs } from '../billing/renewal-reminders.service';
import { MessagingService } from '../messaging/messaging.service';
import { estimateSmsSegments } from '../messaging/sms-segments';
import { QUEUES, QueueService } from '../queues/queue.service';
import { ispName } from '../tenancy/isp-name';
import { creditBlocker, defaultCompensationMessage, describeSeconds, grantSeconds, timeValue } from './compensation-rules';

/** Safety cap: a run bigger than this is almost certainly a wrong filter. */
const MAX_RECIPIENTS = 20_000;
const APPLY_BATCH = 100;
const INSERT_BATCH = 500;

export interface RunInput {
  title: string;
  incidentId?: string | null;
  filters: CompensationFilters;
  grant: CompensationGrant;
  message?: string | null;
  notifyInApp: boolean;
  notifySms: boolean;
  note?: string | null;
}

interface Candidate {
  customerId: string;
  fullName: string;
  accountNumber: string;
  phone: string;
  subscriptionId: string | null;
  expiresAt: Date | null;
  price: number | null;
  validityUnit: string | null;
  validityValue: number | null;
}

type RunRow = typeof compensationRuns.$inferSelect;
type Outage = { startedAt: Date; resolvedAt: Date | null; number: number } | null;

const ids = (xs: string[]) => sql.join(xs.map((x) => sql`${x}::uuid`), sql`, `);

export const runRef = (n: number) => `CMP-${n}`;

/**
 * Compensation (§8.2 outage credits, §26 targeted compensation). A run is: who (filters), what
 * (time or KES credit), preview, maker-checker above the tenant's threshold, then a queued apply
 * that is idempotent per grant (a row lock + status guard) and per incident (one grant per customer).
 */
@Injectable()
export class CompensationService implements OnModuleInit {
  private readonly logger = new Logger(CompensationService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly queue: QueueService,
    private readonly messaging: MessagingService,
    private readonly control: CustomerControlService,
    private readonly incidentsSvc: IncidentsService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
  ) {}

  onModuleInit() {
    this.incidentsSvc.subscribe({
      onResolved: async (i) => {
        await this.proposeOutageCredit(i);
      },
    });
  }

  // ---------------------------------------------------------------- policy

  async policy(tx: Tx, tenantId: string): Promise<OutageCreditPolicy> {
    const [s] = await tx.select({ p: tenantSettings.outageCreditPolicy }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return { ...DEFAULT_OUTAGE_CREDIT_POLICY, ...(s?.p ?? {}) };
  }

  async setPolicy(tenantId: string, patch: Partial<OutageCreditPolicy>) {
    return this.db.tx(async (tx) => {
      const next = { ...(await this.policy(tx, tenantId)), ...patch };
      await tx.update(tenantSettings).set({ outageCreditPolicy: next }).where(eq(tenantSettings.tenantId, tenantId));
      await this.audit.record({ action: 'compensation.policy_updated', targetType: 'tenant', targetId: tenantId, metadata: { ...patch } });
      return next;
    });
  }

  // ---------------------------------------------------------------- who

  private async outage(tx: Tx, incidentId: string | null | undefined): Promise<Outage> {
    if (!incidentId) return null;
    const [i] = await tx.select({ startedAt: incidents.startedAt, resolvedAt: incidents.resolvedAt, number: incidents.number }).from(incidents).where(eq(incidents.id, incidentId));
    if (!i) throw notFound('Outage', 'INCIDENT_NOT_FOUND');
    return i;
  }

  /** Everyone the filters select (customers with a package; credit-only runs also need one, for the timeline). */
  private async candidates(tx: Tx, f: CompensationFilters, outage: Outage, limit = MAX_RECIPIENTS + 1): Promise<Candidate[]> {
    const conds: SQL[] = [];
    // For an outage, "active" means paid up when it started: people whose time ran out during it
    // (suspensions were paused) are exactly who the credit is for.
    if (!f.includeLapsed) conds.push(sql`${subscriptions.expiresAt} > ${outage?.startedAt ?? sql`now()`}`);
    if (f.incidentId) conds.push(sql`exists (select 1 from incident_affected ia where ia.incident_id = ${f.incidentId}::uuid and ia.customer_id = ${customers.id})`);
    if (f.onlineWithinMinutes) {
      const at = outage?.startedAt ?? new Date();
      conds.push(
        sql`exists (select 1 from radius_sessions rs where rs.customer_id = ${customers.id} and rs.started_at <= ${at} and coalesce(rs.stopped_at, rs.updated_at) >= ${at}::timestamptz - make_interval(mins => ${f.onlineWithinMinutes}::int))`,
      );
    }
    if (f.serviceTypes?.length) conds.push(sql`${plans.kind} in (${sql.join(f.serviceTypes.map((t) => sql`${t}`), sql`, `)})`);
    if (f.planIds?.length) conds.push(sql`${subscriptions.planId} in (${ids(f.planIds)})`);
    if (f.nasIds?.length) conds.push(sql`exists (select 1 from service_accounts sa where sa.customer_id = ${customers.id} and sa.nas_id in (${ids(f.nasIds)}))`);
    if (f.siteIds?.length) {
      conds.push(sql`exists (select 1 from service_accounts sa join nas_devices n on n.id = sa.nas_id where sa.customer_id = ${customers.id} and n.site_id in (${ids(f.siteIds)}))`);
    }
    if (f.minTenureDays) conds.push(sql`${customers.createdAt} <= now() - make_interval(days => ${f.minTenureDays}::int)`);
    let who: SQL = conds.length ? sql.join(conds, sql` and `) : sql`true`;
    if (f.include?.length) who = sql`((${who}) or ${customers.id} in (${ids(f.include)}))`;
    if (f.exclude?.length) who = sql`(${who}) and ${customers.id} not in (${ids(f.exclude)})`;

    return tx
      .select({
        customerId: customers.id,
        fullName: customers.fullName,
        accountNumber: customers.accountNumber,
        phone: customers.phone,
        subscriptionId: subscriptions.id,
        expiresAt: subscriptions.expiresAt,
        price: plans.price,
        validityUnit: plans.validityUnit,
        validityValue: plans.validityValue,
      })
      .from(customers)
      .innerJoin(subscriptions, eq(subscriptions.customerId, customers.id))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .where(sql`${customers.deletedAt} is null and ${who}`)
      .orderBy(asc(customers.accountNumber))
      .limit(limit);
  }

  private valueFor(c: Candidate, grant: CompensationGrant, seconds: number): number {
    if (grant.kind === 'credit') return grant.amount;
    if (c.price === null || !c.validityUnit || !c.validityValue) return 0;
    return timeValue(seconds, { price: c.price, validity: { unit: c.validityUnit as 'days', value: c.validityValue } });
  }

  private seconds(grant: CompensationGrant, outage: Outage) {
    try {
      return grantSeconds(grant, outage);
    } catch (err) {
      throw unprocessable('COMPENSATION_NEEDS_OUTAGE', (err as Error).message);
    }
  }

  private async alreadyGiven(tx: Tx, incidentId: string | null | undefined): Promise<Set<string>> {
    if (!incidentId) return new Set();
    const rows = await tx
      .select({ customerId: compensationGrants.customerId })
      .from(compensationGrants)
      .where(and(eq(compensationGrants.incidentId, incidentId), sql`${compensationGrants.status} <> 'skipped'`));
    return new Set(rows.map((r) => r.customerId));
  }

  /** Who, how much, what it says: shown before anyone commits (§26 step 3). */
  async preview(tenantId: string, input: Omit<RunInput, 'title' | 'note'>) {
    return this.db.tx(async (tx) => {
      const filters = { ...input.filters, incidentId: input.incidentId ?? input.filters.incidentId ?? null };
      const outage = await this.outage(tx, filters.incidentId);
      const seconds = this.seconds(input.grant, outage);
      const all = await this.candidates(tx, filters, outage);
      if (all.length > MAX_RECIPIENTS) throw unprocessable('COMPENSATION_TOO_BROAD', `More than ${MAX_RECIPIENTS.toLocaleString()} customers. Narrow it down.`);
      const given = await this.alreadyGiven(tx, filters.incidentId);
      const fresh = all.filter((c) => !given.has(c.customerId));
      const values = fresh.map((c) => this.valueFor(c, input.grant, seconds));
      const total = values.reduce((a, b) => a + b, 0);
      const policy = await this.policy(tx, tenantId);
      const message = input.message?.trim() || defaultCompensationMessage({ isp: await ispName(tx, tenantId), grant: input.grant, seconds, incident: !!outage });
      const per = estimateSmsSegments(message).segments;
      return {
        customers: fresh.length,
        alreadyCompensated: all.length - fresh.length,
        totalValue: total,
        seconds,
        duration: input.grant.kind === 'time' ? describeSeconds(seconds) : null,
        needsApproval: total > policy.approvalAbove,
        approvalAbove: policy.approvalAbove,
        message,
        sms: input.notifySms ? { recipients: fresh.length, segmentsPerMessage: per, totalSegments: per * fresh.length, ...(await this.messaging.smsCost(tenantId, 'lifecycle', per, fresh.length)) } : null,
        sample: fresh.slice(0, 20).map((c, i) => ({ customerId: c.customerId, fullName: c.fullName, accountNumber: c.accountNumber, value: values[i] })),
      };
    });
  }

  // ---------------------------------------------------------------- lifecycle

  private async loadRun(tx: Tx, id: string, lock = false): Promise<RunRow> {
    const q = tx.select().from(compensationRuns).where(eq(compensationRuns.id, id));
    const [r] = lock ? await q.for('update') : await q;
    if (!r) throw notFound('Compensation', 'COMPENSATION_NOT_FOUND');
    return r;
  }

  /** Create a draft (nothing frozen yet; filters can still change). */
  async create(s: StaffPrincipal, input: RunInput) {
    const run = await this.db.tx(async (tx) => {
      await this.outage(tx, input.incidentId);
      this.seconds(input.grant, await this.outage(tx, input.incidentId));
      const [r] = await tx
        .insert(compensationRuns)
        .values({
          tenantId: s.tenantId,
          number: await nextTenantNumber(tx, compensationRuns, s.tenantId, 'compensation'),
          source: 'manual',
          incidentId: input.incidentId ?? null,
          title: input.title.trim(),
          filters: { ...input.filters, incidentId: input.incidentId ?? null },
          grant: input.grant,
          message: input.message?.trim() || null,
          notifyInApp: input.notifyInApp,
          notifySms: input.notifySms,
          note: input.note ?? null,
          createdById: s.id,
        })
        .returning();
      return r;
    });
    await this.audit.record({ action: 'compensation.created', targetType: 'compensation', targetId: run.id, metadata: { ref: runRef(run.number), grant: input.grant } });
    return this.detail(run.id);
  }

  async updateDraft(s: StaffPrincipal, id: string, patch: Partial<RunInput>) {
    await this.db.tx(async (tx) => {
      const r = await this.loadRun(tx, id, true);
      if (r.status !== 'draft') throw conflict('COMPENSATION_NOT_DRAFT', 'Only a draft can be changed');
      const incidentId = patch.incidentId !== undefined ? patch.incidentId : r.incidentId;
      const grant = patch.grant ?? r.grant;
      this.seconds(grant, await this.outage(tx, incidentId));
      await tx
        .update(compensationRuns)
        .set({
          ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
          incidentId,
          filters: { ...(patch.filters ?? r.filters), incidentId },
          grant,
          ...(patch.message !== undefined ? { message: patch.message?.trim() || null } : {}),
          ...(patch.notifyInApp !== undefined ? { notifyInApp: patch.notifyInApp } : {}),
          ...(patch.notifySms !== undefined ? { notifySms: patch.notifySms } : {}),
          ...(patch.note !== undefined ? { note: patch.note } : {}),
        })
        .where(eq(compensationRuns.id, id));
    });
    return this.detail(id);
  }

  /** Freeze the list into grants. Inside the threshold the requester's own say-so is the approval. */
  private async freeze(tx: Tx, r: RunRow): Promise<{ count: number; total: number }> {
    const outage = await this.outage(tx, r.incidentId);
    const seconds = this.seconds(r.grant, outage);
    const all = await this.candidates(tx, r.filters, outage);
    if (all.length > MAX_RECIPIENTS) throw unprocessable('COMPENSATION_TOO_BROAD', `More than ${MAX_RECIPIENTS.toLocaleString()} customers. Narrow it down.`);
    await tx.delete(compensationGrants).where(and(eq(compensationGrants.runId, r.id), eq(compensationGrants.status, 'pending')));
    let count = 0;
    let total = 0;
    for (const part of chunk(all, INSERT_BATCH)) {
      const rows = await tx
        .insert(compensationGrants)
        .values(
          part.map((c) => ({
            tenantId: r.tenantId,
            runId: r.id,
            incidentId: r.incidentId,
            customerId: c.customerId,
            subscriptionId: c.subscriptionId,
            kind: r.grant.kind,
            seconds: r.grant.kind === 'time' ? seconds : 0,
            amount: r.grant.kind === 'credit' ? r.grant.amount : 0,
            value: this.valueFor(c, r.grant, seconds),
          })),
        )
        // Already compensated for this outage (another run): left out, not doubled.
        .onConflictDoNothing()
        .returning({ value: compensationGrants.value });
      count += rows.length;
      total += rows.reduce((a, b) => a + b.value, 0);
    }
    return { count, total };
  }

  async request(s: StaffPrincipal, id: string) {
    const { approved, ref } = await this.db.tx(async (tx) => {
      const r = await this.loadRun(tx, id, true);
      if (r.status !== 'draft') throw conflict('COMPENSATION_NOT_DRAFT', `This compensation is already ${r.status}`);
      const { count, total } = await this.freeze(tx, r);
      if (!count) throw unprocessable('COMPENSATION_EMPTY', 'Nobody matches (or everyone was already compensated for this outage)');
      if (r.notifySms) {
        // Before it is promised to anybody: everyone is told, or the SMS is taken out of the draft.
        const outage = await this.outage(tx, r.incidentId);
        const text = r.message ?? defaultCompensationMessage({ isp: await ispName(tx, r.tenantId), grant: r.grant, seconds: this.seconds(r.grant, outage), incident: !!outage });
        await this.messaging.mustAfford(r.tenantId, 'lifecycle', estimateSmsSegments(text).segments, count);
      }
      const policy = await this.policy(tx, r.tenantId);
      const selfApprove = total <= policy.approvalAbove;
      const now = new Date();
      await tx
        .update(compensationRuns)
        .set({
          status: selfApprove ? 'approved' : 'requested',
          customerCount: count,
          totalValue: total,
          requestedById: s.id,
          requestedAt: now,
          ...(selfApprove ? { decidedById: s.id, decidedAt: now, decisionNote: `Within the KES ${policy.approvalAbove} limit` } : {}),
        })
        .where(eq(compensationRuns.id, id));
      return { approved: selfApprove, ref: runRef(r.number) };
    });
    await this.audit.record({ action: approved ? 'compensation.approved' : 'compensation.requested', targetType: 'compensation', targetId: id, metadata: { ref, self: approved } });
    if (approved) await this.enqueueApply(s.tenantId, id);
    return this.detail(id);
  }

  async decide(s: StaffPrincipal, id: string, approve: boolean, note?: string) {
    const ref = await this.db.tx(async (tx) => {
      const r = await this.loadRun(tx, id, true);
      if (r.status !== 'requested') throw conflict('COMPENSATION_NOT_PENDING', `This compensation is already ${r.status}`);
      if (r.requestedById === s.id || r.createdById === s.id) throw forbidden('Someone else must approve compensation you planned', 'MAKER_CHECKER');
      await tx
        .update(compensationRuns)
        .set({ status: approve ? 'approved' : 'rejected', decidedById: s.id, decidedAt: new Date(), decisionNote: note ?? null })
        .where(eq(compensationRuns.id, id));
      if (!approve) await tx.delete(compensationGrants).where(and(eq(compensationGrants.runId, id), eq(compensationGrants.status, 'pending')));
      return runRef(r.number);
    });
    await this.audit.record({ action: approve ? 'compensation.approved' : 'compensation.rejected', targetType: 'compensation', targetId: id, metadata: { ref, note } });
    if (approve) await this.enqueueApply(s.tenantId, id);
    return this.detail(id);
  }

  async cancel(s: StaffPrincipal, id: string) {
    await this.db.tx(async (tx) => {
      const r = await this.loadRun(tx, id, true);
      if (r.status !== 'draft' && r.status !== 'requested') throw conflict('COMPENSATION_NOT_CANCELLABLE', `A ${r.status} compensation can't be cancelled`);
      await tx.update(compensationRuns).set({ status: 'cancelled', decidedById: s.id, decidedAt: new Date() }).where(eq(compensationRuns.id, id));
      await tx.delete(compensationGrants).where(and(eq(compensationGrants.runId, id), eq(compensationGrants.status, 'pending')));
    });
    await this.audit.record({ action: 'compensation.cancelled', targetType: 'compensation', targetId: id });
    return this.detail(id);
  }

  private enqueueApply(tenantId: string, runId: string) {
    return this.queue.add(QUEUES.billing, 'compensation-apply', { tenantId, runId }, { jobId: `comp-apply-${runId}`, attempts: 5, backoff: { type: 'exponential', delay: 10_000 } });
  }

  // ---------------------------------------------------------------- apply (worker)

  /** Applies every pending grant; safe to run again after a crash (each grant flips once). */
  async processApply(tenantId: string, runId: string) {
    const run = await this.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx
        .update(compensationRuns)
        .set({ status: 'applying' })
        .where(and(eq(compensationRuns.id, runId), inArray(compensationRuns.status, ['approved', 'applying'])))
        .returning();
      return r;
    });
    if (!run) return { skipped: true };
    const outage = await this.db.withTenant(tenantId, (tx) => this.outage(tx, run.incidentId));
    const isp = await this.db.withTenant(tenantId, (tx) => ispName(tx, tenantId));

    for (;;) {
      const batch = await this.db.withTenant(tenantId, (tx) =>
        tx
          .select({ id: compensationGrants.id })
          .from(compensationGrants)
          .where(and(eq(compensationGrants.runId, runId), eq(compensationGrants.status, 'pending')))
          .limit(APPLY_BATCH),
      );
      if (!batch.length) break;
      for (const g of batch) {
        const done = await this.db.withTenant(tenantId, (tx) => this.applyGrant(tx, run, g.id));
        if (done) await this.tell(run, done, outage, isp).catch((err) => this.logger.error({ err, run: runId }, 'Compensation notice failed'));
      }
    }

    const counts = await this.db.withTenant(tenantId, async (tx) => {
      const [c] = await tx
        .select({
          applied: sql<number>`count(*) filter (where status = 'applied')::int`,
          skipped: sql<number>`count(*) filter (where status = 'skipped')::int`,
          value: sql<number>`coalesce(sum(value) filter (where status = 'applied'), 0)::int`,
        })
        .from(compensationGrants)
        .where(eq(compensationGrants.runId, runId));
      await tx
        .update(compensationRuns)
        .set({ status: 'applied', appliedAt: new Date(), appliedCount: c.applied, skippedCount: c.skipped, totalValue: c.value })
        .where(eq(compensationRuns.id, runId));
      return c;
    });
    await this.audit.record({ tenantId, action: 'compensation.applied', targetType: 'compensation', targetId: runId, metadata: { ref: runRef(run.number), ...counts } });
    return counts;
  }

  private async applyGrant(tx: Tx, run: RunRow, grantId: string): Promise<{ customerId: string; seconds: number; amount: number } | null> {
    const [g] = await tx
      .select()
      .from(compensationGrants)
      .where(and(eq(compensationGrants.id, grantId), eq(compensationGrants.status, 'pending')))
      .for('update', { skipLocked: true });
    if (!g) return null;
    const skip = async (reason: string) => {
      await tx.update(compensationGrants).set({ status: 'skipped', skipReason: reason }).where(eq(compensationGrants.id, g.id));
      return null;
    };
    const [c] = await tx.select({ deletedAt: customers.deletedAt }).from(customers).where(eq(customers.id, g.customerId));
    if (!c || c.deletedAt) return skip('Customer removed');
    let extensionId: string | null = null;
    let creditId: string | null = null;
    if (g.kind === 'time') {
      const [sub] = g.subscriptionId ? await tx.select().from(subscriptions).where(eq(subscriptions.id, g.subscriptionId)).for('update') : [];
      if (!sub) return skip('No package to add time to');
      const base = sub.expiresAt && sub.expiresAt > new Date() ? sub.expiresAt : new Date();
      const to = new Date(base.getTime() + g.seconds * 1000);
      const r = await this.control.addTime(tx, sub, { to, seconds: g.seconds }, {
        reason: run.source === 'incident' || run.incidentId ? 'outage' : 'compensation',
        note: `${runRef(run.number)}: ${run.title}`,
        actorId: run.decidedById ?? run.requestedById,
      });
      extensionId = r.extensionId;
    } else {
      const [cr] = await tx
        .insert(customerCredits)
        .values({ tenantId: g.tenantId, customerId: g.customerId, amount: g.amount, kind: 'compensation', note: `${runRef(run.number)}: ${run.title}`, createdById: run.decidedById })
        .returning({ id: customerCredits.id });
      creditId = cr.id;
    }
    await tx.update(compensationGrants).set({ status: 'applied', appliedAt: new Date(), extensionId, creditId }).where(eq(compensationGrants.id, g.id));
    return { customerId: g.customerId, seconds: g.seconds, amount: g.amount };
  }

  private async tell(run: RunRow, g: { customerId: string; seconds: number }, outage: Outage, isp: string) {
    if (!run.notifyInApp && !run.notifySms) return;
    const phone = run.notifySms
      ? await this.db.withTenant(run.tenantId, async (tx) => (await tx.select({ phone: customers.phone }).from(customers).where(eq(customers.id, g.customerId)))[0]?.phone ?? null)
      : null;
    const body = run.message ?? defaultCompensationMessage({ isp, grant: run.grant, seconds: g.seconds, incident: !!outage });
    await this.messaging.notifyCustomer({
      tenantId: run.tenantId,
      customerId: g.customerId,
      type: outage ? 'outage' : 'system',
      title: run.grant.kind === 'credit' ? 'Credit added' : 'Time added',
      body,
      href: '/app',
      dedupeKey: `comp:${run.id}:${g.customerId}`,
      inApp: run.notifyInApp,
      smsTo: phone,
      smsBody: body,
      respectPrefs: false,
      messageClass: 'lifecycle',
      // Given by itself when an outage ended: no reason to wake anybody. Staff who decide see it go at once.
      notBefore: run.decidedById || !phone ? null : await this.quietUntil(run.tenantId),
    });
  }

  private async quietUntil(tenantId: string): Promise<Date | null> {
    const [s] = await this.db.withTenant(tenantId, (tx) => tx.select({ reminderPrefs: tenantSettings.reminderPrefs, timezone: tenantSettings.timezone }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)));
    const p = reminderPrefs(s);
    return p.quiet ? quietHoursEnd(new Date(), s?.timezone ?? 'Africa/Nairobi', { from: p.quietFrom, to: p.quietTo }) : null;
  }

  // ---------------------------------------------------------------- automatic outage credit (§8.2)

  /** On resolve: a proposal per the tenant's policy, once per incident; applied straight away only if the policy says so. */
  async proposeOutageCredit(i: IncidentRow): Promise<string | null> {
    if (!(await this.entitlements.has(i.tenantId, 'outage_credits'))) return null;
    const proposed = await this.db.withTenant(i.tenantId, async (tx) => {
      const policy = await this.policy(tx, i.tenantId);
      if (creditBlocker(policy, i)) return null;
      const grant: CompensationGrant = { kind: 'time', mode: 'outage', unit: policy.unit };
      const [r] = await tx
        .insert(compensationRuns)
        .values({
          tenantId: i.tenantId,
          number: await nextTenantNumber(tx, compensationRuns, i.tenantId, 'compensation'),
          source: 'incident',
          incidentId: i.id,
          title: `Outage credit for ${incidentRef(i.number)}`,
          filters: { incidentId: i.id, onlineWithinMinutes: policy.onlyOnline ? policy.onlineWindowMinutes : null },
          grant,
          notifyInApp: policy.notify,
          notifySms: false,
        })
        .onConflictDoNothing()
        .returning();
      if (!r) return null;
      const { count, total } = await this.freeze(tx, r);
      if (!count) {
        await tx.update(compensationRuns).set({ status: 'cancelled', note: 'Nobody qualified' }).where(eq(compensationRuns.id, r.id));
        return null;
      }
      const auto = policy.autoApply && total <= policy.approvalAbove;
      await tx
        .update(compensationRuns)
        .set({ status: auto ? 'approved' : 'requested', customerCount: count, totalValue: total, requestedAt: new Date(), ...(auto ? { decidedAt: new Date(), decisionNote: 'Applied automatically by policy' } : {}) })
        .where(eq(compensationRuns.id, r.id));
      return { id: r.id, auto, ref: runRef(r.number), count, total };
    });
    if (!proposed) return null;
    await this.audit.record({ tenantId: i.tenantId, action: 'compensation.proposed', targetType: 'compensation', targetId: proposed.id, metadata: { ...proposed, incident: incidentRef(i.number) } });
    if (proposed.auto) await this.enqueueApply(i.tenantId, proposed.id);
    return proposed.id;
  }

  // ---------------------------------------------------------------- reads

  async list(q: PageQuery & { status?: CompensationStatus | 'open' }) {
    return this.db.tx(async (tx) => {
      const where =
        q.status === 'open' ? inArray(compensationRuns.status, ['draft', 'requested', 'approved', 'applying']) : q.status ? eq(compensationRuns.status, q.status) : undefined;
      const [rows, [{ total }]] = await Promise.all([
        tx
          .select({ r: compensationRuns, incidentNumber: incidents.number })
          .from(compensationRuns)
          .leftJoin(incidents, eq(incidents.id, compensationRuns.incidentId))
          .where(where)
          .orderBy(desc(compensationRuns.createdAt))
          .limit(q.limit)
          .offset(offsetOf(q)),
        tx.select({ total: sql<number>`count(*)::int` }).from(compensationRuns).where(where),
      ]);
      return paged(
        rows.map((x) => this.view(x.r, x.incidentNumber)),
        total,
        q,
      );
    });
  }

  private view(r: RunRow, incidentNumber: number | null) {
    return {
      id: r.id,
      ref: runRef(r.number),
      source: r.source,
      title: r.title,
      status: r.status,
      incidentId: r.incidentId,
      incidentRef: incidentNumber ? incidentRef(incidentNumber) : null,
      grant: r.grant,
      customerCount: r.customerCount,
      totalValue: r.totalValue,
      appliedCount: r.appliedCount,
      skippedCount: r.skippedCount,
      createdAt: r.createdAt.toISOString(),
      requestedAt: r.requestedAt?.toISOString() ?? null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      appliedAt: r.appliedAt?.toISOString() ?? null,
    };
  }

  async detail(id: string) {
    return this.db.tx(async (tx) => {
      const r = await this.loadRun(tx, id);
      const [inc] = r.incidentId ? await tx.select({ number: incidents.number }).from(incidents).where(eq(incidents.id, r.incidentId)) : [];
      const staffIds = [r.createdById, r.requestedById, r.decidedById].filter((x): x is string => !!x);
      const people = staffIds.length ? await tx.select({ id: staffUsers.id, fullName: staffUsers.fullName }).from(staffUsers).where(inArray(staffUsers.id, staffIds)) : [];
      const name = (sid: string | null) => people.find((p) => p.id === sid)?.fullName ?? null;
      return {
        ...this.view(r, inc?.number ?? null),
        filters: r.filters,
        message: r.message,
        notifyInApp: r.notifyInApp,
        notifySms: r.notifySms,
        note: r.note,
        createdBy: name(r.createdById),
        createdById: r.createdById,
        requestedBy: r.requestedById ? name(r.requestedById) : r.source === 'incident' ? 'NetPort (outage policy)' : null,
        requestedById: r.requestedById,
        decidedBy: name(r.decidedById),
        decisionNote: r.decisionNote,
      };
    });
  }

  async grants(id: string, q: PageQuery) {
    return this.db.tx(async (tx) => {
      const where = eq(compensationGrants.runId, id);
      const [rows, [{ total }]] = await Promise.all([
        tx
          .select({ g: compensationGrants, fullName: customers.fullName, accountNumber: customers.accountNumber })
          .from(compensationGrants)
          .innerJoin(customers, eq(customers.id, compensationGrants.customerId))
          .where(where)
          .orderBy(asc(customers.accountNumber))
          .limit(q.limit)
          .offset(offsetOf(q)),
        tx.select({ total: sql<number>`count(*)::int` }).from(compensationGrants).where(where),
      ]);
      return paged(
        rows.map(({ g, fullName, accountNumber }) => ({
          customerId: g.customerId,
          fullName,
          accountNumber,
          kind: g.kind,
          seconds: g.seconds,
          amount: g.amount,
          value: g.value,
          status: g.status,
          skipReason: g.skipReason,
          appliedAt: g.appliedAt?.toISOString() ?? null,
        })),
        total,
        q,
      );
    });
  }

  /** For the customer timeline. */
  async forCustomer(customerId: string) {
    const rows = await this.db.tx(async (tx) =>
      tx
        .select({ number: compensationRuns.number, title: compensationRuns.title, kind: compensationGrants.kind, seconds: compensationGrants.seconds, amount: compensationGrants.amount, appliedAt: compensationGrants.appliedAt })
        .from(compensationGrants)
        .innerJoin(compensationRuns, eq(compensationRuns.id, compensationGrants.runId))
        .where(and(eq(compensationGrants.customerId, customerId), eq(compensationGrants.status, 'applied')))
        .orderBy(desc(compensationGrants.appliedAt))
        .limit(50),
    );
    return rows.map(({ number, appliedAt, ...g }) => ({ ref: runRef(number), ...g, appliedAt: appliedAt?.toISOString() ?? null }));
  }
}
