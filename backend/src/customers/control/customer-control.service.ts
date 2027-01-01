import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../../database/database.service';
import {
  approvalRequests,
  customers,
  nasDevices,
  radiusSessions,
  serviceAccounts,
  serviceExtensions,
  staffRoleAssignments,
  staffRoles,
  subscriptions,
  tenants,
  type ApprovalKind,
  type ExtensionReason,
} from '../../database/schema';
import { decryptSecret, encryptSecret } from '../../common/crypto';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../common/errors';
import type { StaffPrincipal } from '../../common/principal';
import { AuditService } from '../../audit/audit.service';
import { AuthService } from '../../auth/auth.service';
import { AccessQueueService } from '../../network/access-queue.service';
import { CredentialsService } from '../../network/credentials/credentials.service';
import { HubClient } from '../../network/hub.client';
import { ACTIVE_CUSTOMER, staffMustLift } from '../../billing/suspension';
import { APPROVAL_TTL_HOURS, CreditService } from './credit.service';
import { describeDuration, extendLimitSeconds, planExtension, type ExtendInput } from './extensions';

/** A RADIUS session with no accounting update for this long is treated as gone. */
const LIVE_WINDOW = sql`interval '15 minutes'`;

export interface ExtendRequest {
  input: ExtendInput;
  reason: ExtensionReason;
  note?: string;
}

type ExtendPayload = { mode: 'add'; amount: number; unit: 'hours' | 'days' } | { mode: 'until'; until: string };

/** MASTER_PLAN §23: what front-line staff do for one customer, with limits and a paper trail. */
@Injectable()
export class CustomerControlService {
  private readonly logger = new Logger(CustomerControlService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly access: AccessQueueService,
    private readonly credentials: CredentialsService,
    private readonly auth: AuthService,
    private readonly hub: HubClient,
    private readonly credits: CreditService,
  ) {}

  // ----------------------------------------------------------------- extend service

  private async limitFor(tx: Tx, staff: StaffPrincipal): Promise<number | null> {
    const roles = await tx
      .select({ limits: staffRoles.limits })
      .from(staffRoleAssignments)
      .innerJoin(staffRoles, eq(staffRoles.id, staffRoleAssignments.roleId))
      .where(eq(staffRoleAssignments.staffId, staff.id));
    return extendLimitSeconds(
      roles.map((r) => r.limits),
      staff.isOwner,
    );
  }

  /** Within the person's limit it happens now; above it, it waits for a second person (§23). */
  async extend(staff: StaffPrincipal, customerId: string, req: ExtendRequest) {
    return this.db.tx(async (tx) => {
      const sub = await this.subscriptionFor(tx, customerId);
      const plan = this.plan(req.input, sub.expiresAt);
      const limit = await this.limitFor(tx, staff);
      if (limit !== null && plan.seconds > limit) {
        const payload: ExtendPayload = 'until' in req.input ? { mode: 'until', until: req.input.until.toISOString() } : { mode: 'add', ...req.input };
        const rows = await tx
          .insert(approvalRequests)
          .values({
            tenantId: staff.tenantId,
            kind: 'extend',
            customerId,
            payload: { ...payload, reason: req.reason, note: req.note ?? null },
            magnitude: plan.seconds,
            reason: req.reason,
            requestedById: staff.id,
            expiresAt: new Date(Date.now() + APPROVAL_TTL_HOURS * 3_600_000),
          })
          .onConflictDoNothing()
          .returning({ id: approvalRequests.id });
        if (!rows[0]) throw conflict('APPROVAL_PENDING', 'An extension for this customer is already waiting for approval');
        await this.audit.record({
          action: 'customer.extend_requested',
          targetType: 'customer',
          targetId: customerId,
          metadata: { approvalId: rows[0].id, seconds: plan.seconds, reason: req.reason, limitSeconds: limit },
        });
        return {
          status: 'pending_approval' as const,
          approvalId: rows[0].id,
          message: `More than you can give on your own (${describeDuration(limit)}). Sent for approval.`,
        };
      }
      const applied = await this.applyExtension(tx, staff, sub, plan, req.reason, req.note ?? null, null);
      return { status: 'applied' as const, ...applied };
    });
  }

  private plan(input: ExtendInput, expiresAt: Date | null) {
    try {
      return planExtension(input, expiresAt);
    } catch (err) {
      throw unprocessable('EXTEND_INVALID', (err as Error).message);
    }
  }

  private async subscriptionFor(tx: Tx, customerId: string) {
    const [c] = await tx.select({ id: customers.id, deletedAt: customers.deletedAt }).from(customers).where(eq(customers.id, customerId));
    if (!c || c.deletedAt) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, customerId)).for('update');
    if (!sub) throw conflict('NO_SUBSCRIPTION', 'This customer has no package yet. Assign one first.');
    return sub;
  }

  private async applyExtension(
    tx: Tx,
    actor: StaffPrincipal,
    sub: typeof subscriptions.$inferSelect,
    plan: { to: Date; seconds: number },
    reason: ExtensionReason,
    note: string | null,
    approvalId: string | null,
  ) {
    const r = await this.addTime(tx, sub, plan, { reason, note, actorId: actor.id, approvalId });
    await this.audit.record({
      action: 'customer.extend',
      targetType: 'customer',
      targetId: sub.customerId,
      metadata: { seconds: plan.seconds, from: sub.expiresAt?.toISOString() ?? null, to: plan.to.toISOString(), reason, note, approvalId, reconnected: r.reconnected },
    });
    return { expiresAt: plan.to.toISOString(), seconds: plan.seconds, reconnected: r.reconnected };
  }

  /**
   * The one way service time is added outside a payment: moves the expiry, records the
   * extension and reconnects a lapsed customer. Callers hold the subscription row lock and audit.
   */
  async addTime(
    tx: Tx,
    sub: typeof subscriptions.$inferSelect,
    plan: { to: Date; seconds: number },
    o: { reason: ExtensionReason; note: string | null; actorId: string | null; approvalId?: string | null },
  ): Promise<{ extensionId: string; reconnected: boolean }> {
    const now = new Date();
    const wasLive = sub.status === 'active' && !!sub.expiresAt && sub.expiresAt > now;
    // Extra time does not lift a suspension that only staff may lift: it is there when they do.
    const [customer] = await tx.select().from(customers).where(eq(customers.id, sub.customerId));
    const held = !!customer && staffMustLift(customer);
    await tx
      .update(subscriptions)
      .set({ expiresAt: plan.to, status: held ? 'suspended' : 'active', startedAt: sub.startedAt ?? now, lastReminderAt: null })
      .where(eq(subscriptions.id, sub.id));
    const [ext] = await tx
      .insert(serviceExtensions)
      .values({
        tenantId: sub.tenantId,
        customerId: sub.customerId,
        subscriptionId: sub.id,
        fromExpiresAt: sub.expiresAt,
        toExpiresAt: plan.to,
        seconds: plan.seconds,
        reason: o.reason,
        note: o.note,
        createdById: o.actorId,
        approvalId: o.approvalId ?? null,
      })
      .returning({ id: serviceExtensions.id });
    if (!wasLive && !held) {
      await tx.update(customers).set(ACTIVE_CUSTOMER).where(eq(customers.id, sub.customerId));
      const actor = o.actorId ? { type: 'staff' as const, id: o.actorId } : { type: 'system' as const };
      await this.access.queueCustomerAccess(tx, sub.tenantId, sub.customerId, 'restore', `ext:${ext.id}`, actor);
    }
    return { extensionId: ext.id, reconnected: !wasLive && !held };
  }

  // ----------------------------------------------------------------- approvals

  /** More time needs customers.extend; credit needs payments.approve, as giving it does. */
  private kindsFor(staff: StaffPrincipal): ApprovalKind[] {
    return [...(staff.permissions.has('customers.extend') ? (['extend'] as const) : []), ...(staff.permissions.has('payments.approve') ? (['credit'] as const) : [])];
  }

  /** Which kind a request is, if this person may decide on that kind. */
  private async kindOf(staff: StaffPrincipal, id: string): Promise<ApprovalKind> {
    const [a] = await this.db.tx((tx) => tx.select({ kind: approvalRequests.kind }).from(approvalRequests).where(eq(approvalRequests.id, id)));
    if (!a) throw notFound('Approval request', 'APPROVAL_NOT_FOUND');
    if (!this.kindsFor(staff).includes(a.kind)) throw forbidden(`Missing permission: ${a.kind === 'credit' ? 'payments.approve' : 'customers.extend'}`, 'MISSING_PERMISSION');
    return a.kind;
  }

  async listApprovals(staff: StaffPrincipal, status: 'requested' | 'all' = 'requested') {
    const kinds = this.kindsFor(staff);
    // Expired here: cheap, and nothing else depends on the exact moment.
    for (const l of await this.db.tx((tx) => this.credits.expire(tx))) await this.audit.record(l);
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({
          a: approvalRequests,
          customerName: customers.fullName,
          accountNumber: customers.accountNumber,
          requestedBy: sql<string | null>`(select full_name from staff_users s where s.id = ${approvalRequests.requestedById})`,
          decidedBy: sql<string | null>`(select full_name from staff_users s where s.id = ${approvalRequests.decidedById})`,
        })
        .from(approvalRequests)
        .leftJoin(customers, eq(customers.id, approvalRequests.customerId))
        .where(and(inArray(approvalRequests.kind, kinds), status === 'requested' ? eq(approvalRequests.status, 'requested') : undefined))
        .orderBy(desc(approvalRequests.createdAt))
        .limit(100);
      return rows.map((r) => ({
        id: r.a.id,
        kind: r.a.kind,
        status: r.a.status,
        customerId: r.a.customerId,
        customerName: r.customerName,
        accountNumber: r.accountNumber,
        seconds: r.a.kind === 'extend' ? r.a.magnitude : 0,
        duration: r.a.kind === 'extend' ? describeDuration(r.a.magnitude) : '',
        /** Credit only: shillings to add, or below zero to take off. */
        amountKes: r.a.kind === 'credit' ? (r.a.payload.creditKes as number) : null,
        reason: r.a.reason,
        note: (r.a.payload.note as string | null) ?? null,
        requestedById: r.a.requestedById,
        requestedBy: r.requestedBy,
        decidedBy: r.decidedBy,
        decisionNote: r.a.decisionNote,
        createdAt: r.a.createdAt.toISOString(),
        expiresAt: r.a.expiresAt.toISOString(),
        decidedAt: r.a.decidedAt?.toISOString() ?? null,
      }));
    });
  }

  async decide(staff: StaffPrincipal, id: string, approve: boolean, note?: string) {
    if ((await this.kindOf(staff, id)) === 'credit') return this.credits.decide(staff, id, approve, note);
    return this.db.tx(async (tx) => {
      const [a] = await tx.select().from(approvalRequests).where(eq(approvalRequests.id, id)).for('update');
      if (!a) throw notFound('Approval request', 'APPROVAL_NOT_FOUND');
      if (a.status !== 'requested') throw conflict('APPROVAL_NOT_PENDING', `This request is already ${a.status}`);
      if (a.expiresAt < new Date()) {
        await tx.update(approvalRequests).set({ status: 'expired' }).where(eq(approvalRequests.id, id));
        throw conflict('APPROVAL_EXPIRED', 'This request expired. Ask for it again.');
      }
      if (a.requestedById === staff.id) throw forbidden('Someone else must approve your own request', 'MAKER_CHECKER');

      if (!approve) {
        await tx.update(approvalRequests).set({ status: 'rejected', decidedById: staff.id, decidedAt: new Date(), decisionNote: note ?? null }).where(eq(approvalRequests.id, id));
        await this.audit.record({ action: 'customer.extend_rejected', targetType: 'customer', targetId: a.customerId, metadata: { approvalId: id, note } });
        return { status: 'rejected' as const };
      }

      const limit = await this.limitFor(tx, staff);
      const p = a.payload as ExtendPayload & { reason: ExtensionReason; note: string | null };
      const sub = await this.subscriptionFor(tx, a.customerId!);
      // Recomputed now: time may have passed since the request.
      const plan = this.plan(p.mode === 'until' ? { until: new Date(p.until) } : { amount: p.amount, unit: p.unit }, sub.expiresAt);
      if (limit !== null && plan.seconds > limit) {
        throw forbidden(`This is more than you can approve (${describeDuration(limit)})`, 'APPROVAL_LIMIT');
      }
      await tx.update(approvalRequests).set({ status: 'approved', decidedById: staff.id, decidedAt: new Date(), decisionNote: note ?? null }).where(eq(approvalRequests.id, id));
      const applied = await this.applyExtension(tx, staff, sub, plan, p.reason, p.note, id);
      return { status: 'approved' as const, ...applied };
    });
  }

  async cancelApproval(staff: StaffPrincipal, id: string) {
    await this.kindOf(staff, id);
    const [row] = await this.db.tx((tx) =>
      tx
        .update(approvalRequests)
        .set({ status: 'cancelled', decidedById: staff.id, decidedAt: new Date() })
        .where(and(eq(approvalRequests.id, id), eq(approvalRequests.status, 'requested'), eq(approvalRequests.requestedById, staff.id)))
        .returning(),
    );
    if (!row) throw notFound('Your pending request', 'APPROVAL_NOT_FOUND');
    await this.audit.record(this.credits.ended(row, 'cancelled'));
    return { status: 'cancelled' as const };
  }

  // ----------------------------------------------------------------- service credentials

  private async account(tx: Tx, id: string) {
    const [a] = await tx.select().from(serviceAccounts).where(eq(serviceAccounts.id, id));
    if (!a) throw notFound('Service account', 'SERVICE_ACCOUNT_NOT_FOUND');
    return a;
  }

  /** Shows a PPPoE/hotspot password to someone allowed, after step-up, with a reason on record. */
  async revealCredential(staff: StaffPrincipal, id: string, reason: string) {
    const a = await this.db.tx((tx) => this.account(tx, id));
    if (!a.passwordEnc) throw conflict('NO_PASSWORD', 'This login has no stored password');
    await this.audit.record({
      action: 'credentials.reveal',
      targetType: 'service_account',
      targetId: a.id,
      metadata: { customerId: a.customerId, username: a.username, reason },
    });
    return { username: a.username, password: decryptSecret(a.passwordEnc, staff.tenantId) };
  }

  /**
   * New password: generated by the ISP's policy (returned once, to give to the customer) or
   * typed. Optionally ends the live session so the router has to log in with the new one.
   */
  async setCredential(staff: StaffPrincipal, id: string, input: { password?: string; disconnect?: boolean }) {
    const result = await this.db.tx(async (tx) => {
      const a = await this.account(tx, id);
      const password = input.password ?? (await this.credentials.passwordFor(tx, staff.tenantId, a.type, a.username));
      await tx.update(serviceAccounts).set({ passwordEnc: encryptSecret(password, staff.tenantId) }).where(eq(serviceAccounts.id, a.id));
      return { a, password };
    });
    await this.audit.record({
      action: input.password ? 'credentials.set' : 'credentials.regenerate',
      targetType: 'service_account',
      targetId: id,
      metadata: { customerId: result.a.customerId, username: result.a.username, disconnect: !!input.disconnect },
    });
    const kicked = input.disconnect ? await this.kickAccount(staff.tenantId, result.a.username) : 0;
    return { username: result.a.username, ...(input.password ? {} : { generatedPassword: result.password }), sessionsEnded: kicked };
  }

  // ----------------------------------------------------------------- portal password

  async portalPassword(staff: StaffPrincipal, customerId: string, mode: 'link' | 'temporary') {
    const [c] = await this.db.tx((tx) =>
      tx
        .select({ id: customers.id, fullName: customers.fullName, phone: customers.phone, email: customers.email, tenantName: tenants.name, tenantSlug: tenants.slug })
        .from(customers)
        .innerJoin(tenants, eq(tenants.id, customers.tenantId))
        .where(and(eq(customers.id, customerId), isNull(customers.deletedAt))),
    );
    if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    if (mode === 'link') {
      await this.auth.issueSubscriberSetPassword({
        tenantId: staff.tenantId,
        tenantName: c.tenantName,
        tenantSlug: c.tenantSlug,
        customerId: c.id,
        email: c.email,
        phone: c.phone,
        fullName: c.fullName,
      });
      await this.audit.record({ action: 'customer.password_link_sent', targetType: 'customer', targetId: c.id, metadata: { channel: c.email ? 'email' : 'sms' } });
      return { sent: true, channel: c.email ? ('email' as const) : ('sms' as const) };
    }
    const r = await this.auth.issueSubscriberTemporaryPassword({ tenantId: staff.tenantId, tenantName: c.tenantName, customerId: c.id, phone: c.phone });
    await this.audit.record({ action: 'customer.temporary_password', targetType: 'customer', targetId: c.id, metadata: { smsSent: r.sent } });
    if (!r.sent) throw unprocessable('SMS_NOT_SENT', 'The password was changed but the SMS could not be sent (check your message balance). Send a reset link instead.');
    return { sent: true, channel: 'sms' as const };
  }

  // ----------------------------------------------------------------- sessions

  async sessions(customerId: string) {
    const rows = await this.db.tx((tx) =>
      tx
        .select({
          id: radiusSessions.id,
          username: radiusSessions.username,
          framedIp: radiusSessions.framedIp,
          mac: radiusSessions.callingStationId,
          startedAt: radiusSessions.startedAt,
          updatedAt: radiusSessions.updatedAt,
          stoppedAt: radiusSessions.stoppedAt,
          sessionSeconds: radiusSessions.sessionSeconds,
          inputBytes: radiusSessions.inputBytes,
          outputBytes: radiusSessions.outputBytes,
          terminateCause: radiusSessions.terminateCause,
          nasName: nasDevices.name,
          live: sql<boolean>`${radiusSessions.stoppedAt} is null and ${radiusSessions.updatedAt} > now() - ${LIVE_WINDOW}`,
        })
        .from(radiusSessions)
        .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
        .where(eq(radiusSessions.customerId, customerId))
        .orderBy(desc(radiusSessions.startedAt))
        .limit(50),
    );
    return rows.map((r) => ({
      ...r,
      startedAt: r.startedAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      stoppedAt: r.stoppedAt?.toISOString() ?? null,
    }));
  }

  /** Ends a live session now (RADIUS Disconnect via the hub). The device may reconnect at once. */
  async kick(staff: StaffPrincipal, customerId: string, sessionId: string) {
    const [s] = await this.db.tx((tx) =>
      tx
        .select({ username: radiusSessions.username, mode: nasDevices.mode, tunnelIp: nasDevices.tunnelIp, secretEnc: nasDevices.radiusSecretEnc })
        .from(radiusSessions)
        .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
        .where(
          and(
            eq(radiusSessions.id, sessionId),
            eq(radiusSessions.customerId, customerId),
            isNull(radiusSessions.stoppedAt),
            gt(radiusSessions.updatedAt, sql`now() - ${LIVE_WINDOW}`),
          ),
        ),
    );
    if (!s) throw notFound('Live session', 'SESSION_NOT_LIVE');
    if (s.mode !== 'radius' || !s.tunnelIp || !s.secretEnc) throw badRequest('ROUTER_NOT_RADIUS', 'This router is not connected through NetPort RADIUS');
    let acked = false;
    try {
      acked = (await this.hub.disconnect({ tunnelIp: s.tunnelIp, secret: decryptSecret(s.secretEnc, staff.tenantId), username: s.username })).acked;
    } catch (err) {
      this.logger.warn({ err, tenantId: staff.tenantId }, 'Disconnect failed');
      throw unprocessable('DISCONNECT_FAILED', 'The router did not answer. Try again, or the session ends at its next re-authentication.');
    }
    await this.audit.record({ action: 'customer.session_kicked', targetType: 'customer', targetId: customerId, metadata: { sessionId, username: s.username, acked } });
    return { acked };
  }

  private async kickAccount(tenantId: string, username: string): Promise<number> {
    const open = await this.db.tx((tx) =>
      tx
        .select({ tunnelIp: nasDevices.tunnelIp, secretEnc: nasDevices.radiusSecretEnc, mode: nasDevices.mode })
        .from(radiusSessions)
        .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
        .where(and(eq(radiusSessions.username, username), isNull(radiusSessions.stoppedAt), gt(radiusSessions.updatedAt, sql`now() - ${LIVE_WINDOW}`))),
    );
    let n = 0;
    for (const s of open) {
      if (s.mode !== 'radius' || !s.tunnelIp || !s.secretEnc) continue;
      const r = await this.hub.disconnect({ tunnelIp: s.tunnelIp, secret: decryptSecret(s.secretEnc, tenantId), username }).catch(() => ({ acked: false }));
      if (r.acked) n++;
    }
    return n;
  }

  // ----------------------------------------------------------------- timeline

  /**
   * One read-only feed of everything that happened to a customer, newest first, 40 at a time.
   * `before` is the `at` of the last item already shown.
   */
  async timeline(customerId: string, opts: { before?: Date; kinds?: string[] }) {
    const before = opts.before ?? new Date(Date.now() + 60_000);
    const cid = customerId;
    const rows = await this.db.tx(async (tx) => {
      const [exists] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, cid));
      if (!exists) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const result = await tx.execute(sql`
        select * from (
          select p.id::text as id, coalesce(p.paid_at, p.created_at) as at, 'payment' as kind,
                 case when p.status = 'duplicate' or p.raw ? 'duplicateOf' then 'Repeat of another payment (KES ' || p.amount || ')'
                      when p.status = 'success' then 'Paid KES ' || coalesce(p.amount_received, p.amount)
                      else 'Payment ' || replace(p.status, '_', ' ') || ' (KES ' || p.amount || ')' end as title,
                 concat_ws(' · ', upper(p.method), p.provider_receipt, p.failure_reason) as detail,
                 null::text as actor, p.status as tone
            from payments p where p.customer_id = ${cid}
          union all
          select d.id::text, d.created_at, 'payment',
                 'KES ' || d.amount || case when d.to_customer_id = ${cid} then ' moved here from another customer' else ' moved to another customer' end,
                 d.reason, null, 'moved'
            from payment_decisions d where d.kind = 'moved' and (d.from_customer_id = ${cid} or d.to_customer_id = ${cid})
          union all
          select l.id::text, l.paid_at, 'payment',
                 'Paid KES ' || l.amount || ' (before NetPort)', concat_ws(' · ', l.method, l.reference, l.source_system), null, 'success'
            from legacy_payments l where l.customer_id = ${cid}
          union all
          select i.id::text, i.created_at, 'invoice',
                 'Invoice ' || i.number || ' · KES ' || i.amount, coalesce(i.description, i.kind) || ' · ' || i.status, null, i.status
            from invoices i where i.customer_id = ${cid}
          union all
          select t.id::text, t.created_at, 'ticket', 'Ticket: ' || t.subject, t.status || ' · ' || t.priority,
                 null, t.status
            from tickets t where t.customer_id = ${cid}
          union all
          select n.id::text, n.created_at, 'message', n.title, left(n.body, 160), null, n.type
            from notifications n where n.customer_id = ${cid}
          union all
          select a.id::text, a.created_at, 'change', replace(a.action, '_', ' '),
                 nullif(concat_ws(' · ', a.metadata->>'reason', a.metadata->>'note'), ''), a.actor_name, a.action
            from audit_logs a where a.target_type = 'customer' and a.target_id = ${cid}
          union all
          select s.id::text, s.started_at, 'session',
                 case when s.stopped_at is null then 'Online on ' || n.name else 'Session on ' || n.name end,
                 concat_ws(' · ', s.framed_ip, s.calling_station_id,
                   round((s.input_bytes + s.output_bytes) / 1048576.0)::text || ' MB',
                   case when s.stopped_at is not null then (s.session_seconds / 60)::text || ' min' end,
                   s.terminate_cause),
                 null, case when s.stopped_at is null then 'live' else 'done' end
            from radius_sessions s join nas_devices n on n.id = s.nas_id where s.customer_id = ${cid}
          union all
          select c.id::text, c.created_at, 'change', 'Customer created', c.source_system, null, 'created'
            from customers c where c.id = ${cid}
        ) feed
        where at < ${before} ${opts.kinds?.length ? sql`and kind in ${opts.kinds}` : sql``}
        order by at desc
        limit 40`);
      return result.rows as { id: string; at: Date | string; kind: string; title: string; detail: string | null; actor: string | null; tone: string }[];
    });
    const items = rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
    return { data: items, nextBefore: items.length === 40 ? items[items.length - 1].at : null };
  }

  /** Customer ids that have a pending approval (for list badges). */
  async pendingFor(customerIds: string[]) {
    if (!customerIds.length) return new Set<string>();
    const rows = await this.db.tx((tx) =>
      tx
        .select({ id: approvalRequests.customerId })
        .from(approvalRequests)
        .where(and(eq(approvalRequests.status, 'requested'), inArray(approvalRequests.customerId, customerIds))),
    );
    return new Set(rows.map((r) => r.id!));
  }
}
