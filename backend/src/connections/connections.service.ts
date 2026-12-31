import { Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, ilike, inArray, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AuditService } from '../audit/audit.service';
import { BillingService } from '../billing/billing.service';
import { runForTenant } from '../common/context';
import { decryptSecret, encryptSecret, hashToken, randomToken } from '../common/crypto';
import { conflict, forbidden, isUniqueViolation, notFound, unprocessable } from '../common/errors';
import { plausiblePoint } from '../common/geo';
import { nextTenantNumber } from '../common/numbering';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import { maskPhone } from '../common/phone';
import type { StaffPrincipal } from '../common/principal';
import { MAX_ACCURACY_M, seesHomes } from '../customers/customer-location.service';
import { CustomersService } from '../customers/customers.service';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  connectionRequests,
  customers,
  DEFAULT_CONNECTION_PREFS,
  jobs,
  OPEN_JOB_STATUSES,
  OPEN_REQUEST_STATUSES,
  plans,
  referrals,
  staffUsers,
  tenantBranding,
  tenants,
  tenantSettings,
  type ConnectionPrefs,
  type GatewayProvider,
  type RequestSource,
  type RequestStatus,
} from '../database/schema';
import { firstName, jobRef } from '../jobs/job-rules';
import { JobsService, type JobRow } from '../jobs/jobs.service';
import { ReferralsService } from '../marketing/referrals.service';
import { likePattern } from '../marketing/segments';
import { MessagingService } from '../messaging/messaging.service';
import { PackageCatalogService } from '../plans/package-catalog.service';
import { ispName } from '../tenancy/isp-name';
import { tenantUrl } from '../tenancy/portal-url';
import type { PublicTenant } from '../tenancy/tenant-resolver.service';
import { ConnectionPaymentsService, type RequestRow } from './connection-payments.service';
import { linkExpired, publicCloseReason, requestRef, searchTerms, trackingSteps, workingCutoff } from './connection-rules';

/** A repeated form (weak network) gets the same answer, link included, for this long. */
const REPLAY_MS = 24 * 60 * 60_000;
/**
 * Public requests one ISP can get in an hour before messages stop. The form is open to anyone, so
 * without this a script could text strangers on the ISP's credit. Requests are still saved and listed.
 */
export const LOUD_REQUESTS_AN_HOUR = 30;
const LIVE_TENANT = ['trial', 'active', 'past_due'];
const TOKEN = /^[A-Za-z0-9_-]{40,64}$/;
const ACTIVE_REQUESTS = ['new', 'contacted', 'booked', 'installed'] as const;

export interface RequestInput {
  fullName: string;
  phone: string;
  altPhone?: string | null;
  email?: string | null;
  area: string;
  address?: string | null;
  planId?: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  preferredDate?: string | null;
  notes?: string | null;
}
export type RequestPatch = Partial<Omit<RequestInput, 'lat' | 'lng' | 'accuracyM'>>;

export interface BookInput {
  planId?: string;
  assigneeId?: string | null;
  scheduledStart?: Date | null;
  scheduledEnd?: Date | null;
  notes?: string | null;
}

const referrer = alias(customers, 'referrer');
const requestGone = () => notFound('Request', 'REQUEST_NOT_FOUND');
const alreadyOpen = () => conflict('REQUEST_ALREADY_OPEN', 'This phone already has an open request. Find it in the list instead of adding another.');
const customerExists = (what = 'phone number') => conflict('CUSTOMER_EXISTS', `This ${what} already belongs to a customer. Open their page instead.`);

/**
 * People who ask to be connected, from the first message until they are a paying customer. The
 * public side is keyed by a random link; the staff side is the "New requests" list. Everything
 * about money lives in ConnectionPaymentsService.
 */
@Injectable()
export class ConnectionsService {
  private readonly logger = new Logger(ConnectionsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly money: ConnectionPaymentsService,
    private readonly referralsSvc: ReferralsService,
    private readonly customersSvc: CustomersService,
    private readonly jobsSvc: JobsService,
    private readonly billing: BillingService,
    private readonly catalog: PackageCatalogService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  private async prefs(tx: Tx, tenantId: string): Promise<ConnectionPrefs> {
    const [s] = await tx.select({ p: tenantSettings.connectionPrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return { ...DEFAULT_CONNECTION_PREFS, ...(s?.p ?? {}) };
  }

  /** A home package that can be sold now, or a plain refusal. */
  private async plan(tx: Tx, id: string) {
    const [p] = await tx.select().from(plans).where(and(eq(plans.id, id), isNull(plans.deletedAt), eq(plans.isActive, true), ne(plans.kind, 'hotspot')));
    if (!p) throw unprocessable('PLAN_NOT_AVAILABLE', 'That package is not available. Pick another one.');
    return p;
  }

  private async customerWith(tx: Tx, phone: string, email?: string | null, exceptId?: string | null): Promise<'phone number' | 'email' | null> {
    const others = and(isNull(customers.deletedAt), exceptId ? ne(customers.id, exceptId) : undefined);
    const [byPhone] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.phone, phone), others)).limit(1);
    if (byPhone) return 'phone number';
    if (!email) return null;
    const [byEmail] = await tx.select({ id: customers.id }).from(customers).where(and(sql`lower(${customers.email}) = ${email.toLowerCase()}`, others)).limit(1);
    return byEmail ? 'email' : null;
  }

  // ---------------------------------------------------------------- the public side

  info(tenant: PublicTenant) {
    return this.db.tx(async (tx) => {
      const prefs = await this.prefs(tx, tenant.id);
      return { enabled: prefs.websiteForm && LIVE_TENANT.includes(tenant.status), ispName: await ispName(tx, tenant.id), supportPhone: await this.supportPhone(tx, tenant.id), payWhen: prefs.payWhen };
    });
  }

  private async supportPhone(tx: Tx, tenantId: string): Promise<string | null> {
    const [b] = await tx.select({ phone: tenantBranding.supportPhone }).from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId));
    return b?.phone || null;
  }

  async ask(tenant: PublicTenant, input: RequestInput & { code?: string; idempotencyKey: string }) {
    if (!LIVE_TENANT.includes(tenant.status)) throw forbidden('This provider is not taking new requests right now.', 'CONNECT_FORM_OFF');
    const { code, idempotencyKey, ...rest } = input;
    const r = await this.create(tenant.id, rest, { source: code ? 'referral' : 'website', code, key: `web:${idempotencyKey}` });
    if (r.outcome === 'open') {
      await this.resendLink(r.row);
      return { outcome: 'already_open' as const, phoneMasked: maskPhone(input.phone) };
    }
    if (r.outcome === 'created' && !r.quiet) await this.announce(r.row).catch((err: Error) => this.logger.error({ request: r.row.id, err: err.message }, 'ISP not told about a new request'));
    return { outcome: 'created' as const, ref: requestRef(r.row.number), token: decryptSecret(r.row.tokenEnc, tenant.id), phoneMasked: maskPhone(r.row.phone) };
  }

  private async create(
    tenantId: string,
    input: RequestInput,
    o: { source: RequestSource; code?: string; key: string; staffId?: string },
  ): Promise<{ outcome: 'created' | 'repeated' | 'open'; row: RequestRow; quiet?: boolean }> {
    const made = await this.db.tx(async (tx) => {
      // One at a time per phone, so a double tap finds the first one.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`connect:${tenantId}:${input.phone}`}, 0))`);
      const [same] = await tx.select().from(connectionRequests).where(and(eq(connectionRequests.tenantId, tenantId), eq(connectionRequests.idempotencyKey, o.key)));
      if (same) {
        if (same.phone !== input.phone || same.createdAt.getTime() < Date.now() - REPLAY_MS) throw conflict('IDEMPOTENCY_KEY_USED', 'This form was already sent. Open it again to send a new request.');
        return { outcome: 'repeated' as const, row: same };
      }
      if (o.source === 'website' && !(await this.prefs(tx, tenantId)).websiteForm) throw forbidden('This provider takes new requests by invite or by phone only.', 'CONNECT_FORM_OFF');
      const [open] = await tx
        .select()
        .from(connectionRequests)
        .where(and(eq(connectionRequests.tenantId, tenantId), eq(connectionRequests.phone, input.phone), inArray(connectionRequests.status, [...OPEN_REQUEST_STATUSES])));
      if (open) {
        if (o.staffId) throw alreadyOpen();
        return { outcome: 'open' as const, row: open };
      }

      if (input.planId) {
        // Visitors choose from what the ISP shows in public; staff from every home package.
        const shown = o.staffId ? null : await this.catalog.visibleFor(tx, { channel: 'portal' });
        const plan = await this.plan(tx, input.planId);
        if (shown && !shown.some((e) => e.plan.id === plan.id)) throw unprocessable('PLAN_NOT_AVAILABLE', 'That package is not available. Pick another one.');
      }
      let referralId: string | null = null;
      if (o.code) {
        const a = await this.referralsSvc.attributeIn(tx, tenantId, { code: o.code, name: input.fullName, phone: input.phone, email: input.email || undefined });
        if (!a.ok) throw unprocessable(a.code, a.error);
        referralId = a.referralId;
      } else {
        const taken = await this.customerWith(tx, input.phone, input.email);
        if (taken && o.staffId) throw customerExists(taken);
        if (taken) throw unprocessable('INVITEE_ALREADY_CUSTOMER', `This ${taken} already belongs to a customer. Log in to your account, or call us.`);
      }

      const point = input.lat != null && input.lng != null && plausiblePoint(input.lat, input.lng) ? { lat: input.lat, lng: input.lng, accuracyM: input.accuracyM == null ? null : Math.round(input.accuracyM) } : {};
      const token = randomToken(32);
      const [row] = await tx
        .insert(connectionRequests)
        .values({
          tenantId,
          number: await nextTenantNumber(tx, connectionRequests, tenantId, 'connection-request'),
          source: o.source,
          referralId,
          planId: input.planId ?? null,
          fullName: input.fullName,
          phone: input.phone,
          altPhone: input.altPhone && input.altPhone !== input.phone ? input.altPhone : null,
          email: input.email || null,
          area: input.area,
          address: input.address || null,
          ...point,
          preferredDate: input.preferredDate ?? null,
          notes: input.notes || null,
          tokenHash: hashToken(token),
          tokenEnc: encryptSecret(token, tenantId),
          idempotencyKey: o.key,
          // Someone on the phone or at the counter has already been spoken to.
          ...(o.staffId ? { status: 'contacted' as const, contactedAt: new Date(), contactedById: o.staffId } : {}),
          linkSentAt: new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw conflict('IDEMPOTENCY_KEY_USED', 'This form was already sent. Open it again to send a new request.');
      if (o.staffId) return { outcome: 'created' as const, row, quiet: false };
      const [{ n }] = await tx
        .select({ n: count() })
        .from(connectionRequests)
        .where(and(eq(connectionRequests.tenantId, tenantId), ne(connectionRequests.source, 'staff'), gt(connectionRequests.createdAt, sql`now() - interval '1 hour'`)));
      return { outcome: 'created' as const, row, quiet: n > LOUD_REQUESTS_AN_HOUR };
    });
    if (made.outcome === 'created') {
      await this.audit.record({ action: 'connection_request.created', targetType: 'connection_request', targetId: made.row.id, tenantId, metadata: { ref: requestRef(made.row.number), source: o.source } });
      if (made.quiet) this.logger.warn({ tenantId, request: made.row.id }, 'Many requests in an hour: saved without messages');
      else await this.sms(made.row.id, `new:${made.row.id}`, ({ isp, link }) => `${isp}: we got your request to be connected (${requestRef(made.row.number)}). Follow it here: ${link}`);
    }
    return made;
  }

  /** One SMS to the person, best effort: an SMS outage never breaks a request. */
  private async sms(id: string, key: string, text: (m: { isp: string; link: string }) => string) {
    try {
      const m = await this.db.tx(async (tx) => {
        const [r] = await tx.select().from(connectionRequests).where(eq(connectionRequests.id, id));
        const c = await this.money.customerOf(tx, r);
        return { tenantId: r.tenantId, phone: c?.phone ?? r.phone, isp: await ispName(tx, r.tenantId), link: await this.money.link(tx, r) };
      });
      await this.messaging.queueSms(m.phone, text(m), { jobId: `connect-${key}`, tenantId: m.tenantId, messageClass: 'lifecycle', relatedType: 'connection_request', relatedId: id });
    } catch (err) {
      this.logger.warn({ request: id, err: (err as Error).message }, 'Connection SMS not sent');
    }
  }

  /** The person already has a request: their own phone gets the link again, at most once an hour. */
  private async resendLink(r: RequestRow) {
    const now = new Date();
    const [mine] = await this.db.tx((tx) =>
      tx
        .update(connectionRequests)
        .set({ linkSentAt: now, updatedAt: sql`${connectionRequests.updatedAt}` })
        .where(and(eq(connectionRequests.id, r.id), or(isNull(connectionRequests.linkSentAt), lt(connectionRequests.linkSentAt, new Date(now.getTime() - 60 * 60_000)))))
        .returning({ id: connectionRequests.id }),
    );
    if (mine) await this.sms(r.id, `link:${r.id}:${now.getTime()}`, ({ isp, link }) => `${isp}: you already have a request with us (${requestRef(r.number)}). Follow it here: ${link}`);
  }

  /** Tells the ISP. The home's exact spot is never in a message. */
  private async announce(r: RequestRow, reminder?: { hours: number }): Promise<void> {
    const info = await this.db.tx(async (tx) => {
      const [t] = await tx.select({ slug: tenants.slug, owner: tenants.ownerEmail }).from(tenants).where(eq(tenants.id, r.tenantId));
      const [b] = await tx.select({ email: tenantBranding.supportEmail }).from(tenantBranding).where(eq(tenantBranding.tenantId, r.tenantId));
      const [p] = r.planId ? await tx.select({ name: plans.name }).from(plans).where(eq(plans.id, r.planId)) : [];
      return { slug: t.slug, plan: p?.name ?? 'not chosen yet', to: [...new Set([t.owner, b?.email].filter((e): e is string => !!e).map((e) => e.toLowerCase()))] };
    });
    const ref = requestRef(r.number);
    const text = [
      reminder ? `${r.fullName} asked to be connected and nobody has called them yet (${reminder.hours} working hour${reminder.hours === 1 ? '' : 's'} or more).` : `${r.fullName} asked to be connected${r.source === 'referral' ? ', invited by one of your customers' : ''}.`,
      `Phone: ${r.phone}\nPlace: ${r.area}\nPackage: ${info.plan}${r.preferredDate ? `\nPreferred day: ${r.preferredDate}` : ''}`,
      `Call them and book the visit: ${tenantUrl(info.slug, '/admin/requests')}`,
    ].join('\n\n');
    for (const to of info.to) {
      await this.messaging
        .queueEmail({ to, subject: reminder ? `Still waiting for a call: ${r.fullName} (${ref})` : `New request to be connected: ${r.fullName} (${ref})`, text }, `connect-${reminder ? 'remind' : 'alert'}:${r.id}:${to}`, { tenantId: r.tenantId, messageClass: 'staff', urgent: true })
        .catch((err: Error) => this.logger.warn({ request: r.id, err: err.message }, 'New request email not queued'));
    }
  }

  /** A link works only on the page of the ISP it belongs to, and stops 30 days after the end. */
  private async byToken(token: string): Promise<RequestRow> {
    if (!TOKEN.test(token)) throw requestGone();
    const [r] = await this.db.tx((tx) => tx.select().from(connectionRequests).where(eq(connectionRequests.tokenHash, hashToken(token))));
    if (!r || linkExpired(r)) throw requestGone();
    return r;
  }

  async track(token: string) {
    const r = await this.byToken(token);
    const view = await this.db.tx(async (tx) => {
      const [p] = r.planId ? await tx.select({ name: plans.name, price: plans.price }).from(plans).where(eq(plans.id, r.planId)) : [];
      const [j] = r.jobId
        ? await tx
            .select({ status: jobs.status, start: jobs.scheduledStart, end: jobs.scheduledEnd, enRouteAt: jobs.enRouteAt, technician: staffUsers.fullName })
            .from(jobs)
            .leftJoin(staffUsers, eq(staffUsers.id, jobs.assigneeId))
            .where(eq(jobs.id, r.jobId))
        : [];
      return {
        plan: p,
        job: j,
        phone: (await this.money.customerOf(tx, r))?.phone ?? r.phone,
        isp: await ispName(tx, r.tenantId),
        supportPhone: await this.supportPhone(tx, r.tenantId),
        payWhen: r.payWhen ?? (await this.prefs(tx, r.tenantId)).payWhen,
      };
    });
    const { plan, job, payWhen } = view;
    const block = await this.money.block(r);
    const { price, ...payment } = block ?? { price: null };
    return {
      ref: requestRef(r.number),
      firstName: r.fullName.trim().split(/\s+/)[0],
      phoneMasked: maskPhone(view.phone),
      ispName: view.isp,
      supportPhone: view.supportPhone,
      planName: plan?.name ?? null,
      // Once billed, the billed price: an offer may have lowered it.
      price: price ?? plan?.price ?? null,
      status: r.status,
      payWhen,
      steps: trackingSteps({ ...r, payWhen, enRouteAt: job?.enRouteAt ?? null }),
      visit:
        r.status === 'booked' && job?.start && OPEN_JOB_STATUSES.includes(job.status)
          ? { start: job.start.toISOString(), end: job.end?.toISOString() ?? null, technicianFirstName: job.technician ? firstName(job.technician) : null }
          : null,
      closeReason: publicCloseReason(r.status),
      payment: block ? payment : null,
      loginUrl: r.status === 'connected' ? '/auth/login' : null,
    };
  }

  async pay(token: string, b: { idempotencyKey: string; phone?: string }) {
    return this.money.pay((await this.byToken(token)).id, { key: b.idempotencyKey, phone: b.phone });
  }

  async checkout(token: string, b: { idempotencyKey: string; provider: GatewayProvider; returnOrigin: string }) {
    return this.money.checkout((await this.byToken(token)).id, { key: b.idempotencyKey, provider: b.provider, returnOrigin: b.returnOrigin });
  }

  async loginLink(token: string) {
    return this.money.loginLink(await this.byToken(token));
  }

  // ---------------------------------------------------------------- the staff list

  private rows(tx: Tx) {
    return tx
      .select({
        r: connectionRequests,
        plan: { id: plans.id, name: plans.name, price: plans.price },
        referrer: { id: referrer.id, name: referrer.fullName },
        customer: { accountNumber: customers.accountNumber, fullName: customers.fullName, phone: customers.phone, deletedAt: customers.deletedAt },
        job: { number: jobs.number, status: jobs.status, start: jobs.scheduledStart },
        technician: staffUsers.fullName,
      })
      .from(connectionRequests)
      .leftJoin(plans, eq(plans.id, connectionRequests.planId))
      .leftJoin(referrals, eq(referrals.id, connectionRequests.referralId))
      .leftJoin(referrer, eq(referrer.id, referrals.referrerCustomerId))
      .leftJoin(customers, eq(customers.id, connectionRequests.customerId))
      .leftJoin(jobs, eq(jobs.id, connectionRequests.jobId))
      .leftJoin(staffUsers, eq(staffUsers.id, jobs.assigneeId));
  }

  private async dto(tx: Tx, staff: StaffPrincipal, row: Awaited<ReturnType<ConnectionsService['rows']>>[number], x: { prefs: ConnectionPrefs; cutoff: Date }) {
    const { r, plan, job } = row;
    const c = row.customer && !row.customer.deletedAt ? row.customer : null;
    const unpaid = c && !r.paidAt && (r.status === 'contacted' || r.status === 'booked' || r.status === 'installed');
    const home = seesHomes(staff);
    const at = (d: Date | null | undefined) => d?.toISOString() ?? null;
    return {
      id: r.id,
      ref: requestRef(r.number),
      source: r.source,
      status: r.status,
      fullName: c?.fullName ?? r.fullName,
      phone: c?.phone ?? r.phone,
      altPhone: r.altPhone,
      email: r.email,
      area: r.area,
      address: r.address,
      lat: home ? r.lat : null,
      lng: home ? r.lng : null,
      accuracyM: home ? r.accuracyM : null,
      preferredDate: r.preferredDate,
      notes: r.notes,
      plan,
      referrer: row.referrer,
      customerId: c ? r.customerId : null,
      customerAccountNumber: c?.accountNumber ?? null,
      jobId: r.jobId,
      jobRef: job ? jobRef(job.number) : null,
      jobStatus: job?.status ?? null,
      visitStart: at(job?.start),
      technicianName: row.technician,
      amountDue: unpaid ? ((await this.money.due(tx, r))?.amount ?? null) : null,
      payWhen: r.payWhen ?? x.prefs.payWhen,
      paidAt: at(r.paidAt),
      createdAt: r.createdAt.toISOString(),
      contactedAt: at(r.contactedAt),
      bookedAt: at(r.bookedAt),
      installedAt: at(r.installedAt),
      connectedAt: at(r.connectedAt),
      closeReason: r.closeReason,
      waitingTooLong: r.status === 'new' && r.createdAt <= x.cutoff,
    };
  }

  private async context(tx: Tx, tenantId: string) {
    const prefs = await this.prefs(tx, tenantId);
    return { prefs, cutoff: workingCutoff(new Date(), prefs.remindAfterHours) };
  }

  list(staff: StaffPrincipal, q: PageQuery & { status: 'open' | RequestStatus; search?: string }) {
    return this.db.tx(async (tx) => {
      const conds: SQL[] = [q.status === 'open' ? inArray(connectionRequests.status, [...ACTIVE_REQUESTS]) : eq(connectionRequests.status, q.status)];
      if (q.search) {
        const like = likePattern(q.search);
        const { number, phone } = searchTerms(q.search);
        conds.push(
          or(
            ilike(connectionRequests.fullName, like),
            ilike(connectionRequests.area, like),
            number !== null ? eq(connectionRequests.number, number) : undefined,
            ...(phone ? [connectionRequests.phone, connectionRequests.altPhone, customers.phone].map((col) => ilike(col, likePattern(phone))) : []),
          )!,
        );
      }
      const where = and(...conds);
      const [{ total }] = await tx.select({ total: count() }).from(connectionRequests).leftJoin(customers, eq(customers.id, connectionRequests.customerId)).where(where);
      // Whoever has waited longest is first; finished ones, newest first.
      const finished = q.status === 'connected' || q.status === 'cancelled' || q.status === 'no_coverage';
      const rows = await this.rows(tx)
        .where(where)
        .orderBy(finished ? desc(connectionRequests.updatedAt) : asc(connectionRequests.createdAt), asc(connectionRequests.id))
        .limit(q.limit)
        .offset(offsetOf(q));
      const x = await this.context(tx, staff.tenantId);
      const data = [];
      for (const row of rows) data.push(await this.dto(tx, staff, row, x));
      return paged(data, total, q);
    });
  }

  get(staff: StaffPrincipal, id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await this.rows(tx).where(eq(connectionRequests.id, id));
      if (!row) throw requestGone();
      return this.dto(tx, staff, row, await this.context(tx, staff.tenantId));
    });
  }

  summary(staff: StaffPrincipal) {
    return this.db.tx(async (tx) => {
      const { cutoff } = await this.context(tx, staff.tenantId);
      const n = (s: RequestStatus) => sql<number>`count(*) filter (where ${connectionRequests.status} = ${s})::int`;
      const [k] = await tx
        .select({
          new: n('new'),
          contacted: n('contacted'),
          booked: n('booked'),
          installed: n('installed'),
          noCoverage: n('no_coverage'),
          waitingTooLong: sql<number>`count(*) filter (where ${connectionRequests.status} = 'new' and ${connectionRequests.createdAt} <= ${cutoff})::int`,
        })
        .from(connectionRequests)
        .where(inArray(connectionRequests.status, [...OPEN_REQUEST_STATUSES]));
      const key = sql`lower(trim(${connectionRequests.area}))`;
      const noCoverageAreas = await tx
        .select({ area: sql<string>`min(trim(${connectionRequests.area}))`, count: count() })
        .from(connectionRequests)
        .where(eq(connectionRequests.status, 'no_coverage'))
        .groupBy(key)
        .orderBy(desc(count()), asc(key))
        .limit(10);
      return { ...k, noCoverageAreas };
    });
  }

  async add(staff: StaffPrincipal, input: RequestInput & { idempotencyKey: string }) {
    const { idempotencyKey, ...rest } = input;
    const r = await this.create(staff.tenantId, rest, { source: 'staff', key: `staff:${staff.id}:${idempotencyKey}`, staffId: staff.id });
    return this.get(staff, r.row.id);
  }

  /** Locks the request, applies the change, and answers with how it looks now. */
  private async change(staff: StaffPrincipal, id: string, fn: (tx: Tx, r: RequestRow) => Promise<Partial<typeof connectionRequests.$inferInsert> | null>) {
    try {
      await this.db.tx(async (tx) => {
        const r = await this.money.lock(tx, id);
        if (!r) throw requestGone();
        const set = await fn(tx, r);
        if (set) await tx.update(connectionRequests).set(set).where(eq(connectionRequests.id, id));
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw alreadyOpen();
      throw err;
    }
    return this.get(staff, id);
  }

  update(staff: StaffPrincipal, id: string, patch: RequestPatch) {
    return this.change(staff, id, async (tx, r) => {
      if (r.customerId || !['new', 'contacted', 'no_coverage'].includes(r.status)) throw conflict('REQUEST_BOOKED', 'This request is already booked or closed. Change the details on the customer’s page.');
      if (patch.planId) await this.plan(tx, patch.planId);
      const phone = patch.phone ?? r.phone;
      const email = patch.email !== undefined ? patch.email || null : r.email;
      if (patch.phone || patch.email) {
        const taken = await this.customerWith(tx, phone, email);
        if (taken) throw customerExists(taken);
      }
      // The invite follows the person, or it could never be matched to them.
      if (r.referralId && (patch.phone || patch.email !== undefined || patch.fullName)) {
        await tx
          .update(referrals)
          .set({ refereePhone: phone, refereeEmail: email, refereeName: patch.fullName ?? r.fullName })
          .where(and(eq(referrals.id, r.referralId), isNull(referrals.refereeCustomerId)));
      }
      const set = {
        ...patch,
        ...(patch.email !== undefined ? { email } : {}),
        ...(patch.address !== undefined ? { address: patch.address || null } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes || null } : {}),
      };
      return Object.keys(set).length ? set : null;
    });
  }

  contacted(staff: StaffPrincipal, id: string) {
    return this.change(staff, id, (_tx, r) => {
      if (r.status === 'contacted') return Promise.resolve(null);
      if (r.status !== 'new') throw conflict('REQUEST_STATUS', 'Only a new request can be marked as called.');
      return Promise.resolve({ status: 'contacted' as const, contactedAt: new Date(), contactedById: staff.id });
    });
  }

  noCoverage(staff: StaffPrincipal, id: string, note?: string) {
    return this.change(staff, id, async (tx, r) => {
      if (r.status === 'no_coverage') return note ? { closeReason: note } : null;
      if (r.status !== 'new' && r.status !== 'contacted') throw conflict('REQUEST_STATUS', 'This request is already booked or closed.');
      await this.release(tx, r);
      return { status: 'no_coverage' as const, contactedAt: r.contactedAt ?? new Date(), contactedById: r.contactedById ?? staff.id, closeReason: note || null };
    });
  }

  reopen(staff: StaffPrincipal, id: string) {
    return this.change(staff, id, async (tx, r) => {
      if (r.status === 'contacted') return null;
      if (r.status !== 'no_coverage' && r.status !== 'cancelled') throw conflict('REQUEST_STATUS', 'Only a closed request can be opened again.');
      const customer = await this.money.customerOf(tx, r);
      const taken = await this.customerWith(tx, customer?.phone ?? r.phone, null, customer?.id);
      if (taken) throw customerExists(taken);
      return {
        status: 'contacted' as const,
        contactedAt: r.contactedAt ?? new Date(),
        contactedById: r.contactedById ?? staff.id,
        closedAt: null,
        closeReason: null,
        // A fresh start for the visit; a deleted customer is not brought back.
        jobId: null,
        bookedAt: null,
        bookedById: null,
        installedAt: null,
        payWhen: null,
        promptState: null,
        promptAt: null,
        installedSmsAt: null,
        ...(customer ? {} : { customerId: null, invoiceId: null, paidAt: null, timeBackSeconds: null }),
      };
    });
  }

  /**
   * Before a request with a customer is closed: nothing may be on its way or already paid, and the
   * package bill is withdrawn, so nobody is chased for it. Money that still comes later finds no
   * bill and stays as the customer's credit.
   */
  private async release(tx: Tx, r: RequestRow): Promise<void> {
    if (await this.money.paymentInProgress(tx, r)) throw conflict('PAYMENT_IN_PROGRESS', 'A payment is being made right now. Wait a minute, then try again.');
    if (!r.customerId) return;
    const paid = !!r.paidAt || !!(await this.money.paidInvoice(tx, r)) || (r.status === 'installed' && (await this.billing.balance(tx, r.customerId)) > 0);
    if (paid) throw conflict('REQUEST_PAID', 'This customer has already paid. Finish the installation, or refund them first.');
    const invoice = await this.money.dueInvoice(tx, r);
    if (invoice) await this.billing.voidInvoice(tx, invoice.id);
  }

  async cancel(staff: StaffPrincipal, id: string, reason: string) {
    await this.db.tx(async (tx) => {
      const [seen] = await tx.select({ jobId: connectionRequests.jobId }).from(connectionRequests).where(eq(connectionRequests.id, id));
      if (!seen) throw requestGone();
      // The job first, like the technician finishing it at this moment.
      if (seen.jobId) await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, seen.jobId)).for('update');
      const r = await this.money.lock(tx, id);
      if (!r) throw requestGone();
      if (r.status === 'cancelled') return;
      if (r.jobId !== seen.jobId) throw conflict('REQUEST_CHANGED', 'Someone just changed this request. Look again, then try once more.');
      if (r.status === 'connected') throw conflict('REQUEST_STATUS', 'This customer is connected already. Use their customer page.');
      await this.release(tx, r);
      if (r.jobId && r.status === 'booked') await this.jobsSvc.cancelIn(tx, staff, r.jobId, `Request ${requestRef(r.number)} cancelled: ${reason}`);
      await tx.update(connectionRequests).set({ status: 'cancelled', closedAt: new Date(), closeReason: reason }).where(eq(connectionRequests.id, id));
    });
    return this.get(staff, id);
  }

  /** Customer, first bill and installation job in one go. Pressed twice, the second press shows the first booking. */
  async book(staff: StaffPrincipal, id: string, b: BookInput) {
    let done: { job: JobRow; request: RequestRow; customerId: string; made: boolean } | null;
    try {
      done = await this.db.tx((tx) => this.bookIn(tx, staff, id, b));
    } catch (err) {
      if (isUniqueViolation(err)) throw customerExists();
      throw err;
    }
    if (done) {
      const { job, request, customerId, made } = done;
      if (made) await this.audit.record({ action: 'customer.create', targetType: 'customer', targetId: customerId, metadata: { request: requestRef(request.number) } });
      await this.audit.record({ action: 'connection_request.booked', targetType: 'connection_request', targetId: id, metadata: { job: jobRef(job.number), customerId } });
      await this.jobsSvc.announce(job).catch((err: Error) => this.logger.error({ request: id, err: err.message }, 'Technician not told about the visit'));
      await this.tellBooked(request, job);
    }
    return this.get(staff, id);
  }

  private async bookIn(tx: Tx, staff: StaffPrincipal, id: string, b: BookInput) {
    const r = await this.money.lock(tx, id);
    if (!r) throw requestGone();
    if (r.status === 'booked') return null;
    if (r.status !== 'new' && r.status !== 'contacted') throw conflict('REQUEST_STATUS', r.status === 'installed' || r.status === 'connected' ? 'This visit is already done.' : 'This request is closed. Open it again first.');
    const planId = b.planId ?? r.planId;
    if (!planId) throw unprocessable('PLAN_REQUIRED', 'Choose the package first.');
    const plan = await this.plan(tx, planId);

    // Kept from an earlier booking whose job was cancelled, unless it was deleted since.
    const kept = await this.money.customerOf(tx, r);
    const taken = await this.customerWith(tx, kept?.phone ?? r.phone, kept ? null : r.email, kept?.id);
    if (taken) throw customerExists(taken);
    const paidAt = kept ? (r.paidAt ?? (await this.money.paidInvoice(tx, r))?.paidAt ?? null) : null;
    if (paidAt && r.planId && planId !== r.planId) throw conflict('PLAN_ALREADY_PAID', 'This customer has paid for another package. Book the visit with that one, then change it on their page.');

    let customerId: string;
    let invoiceId = r.invoiceId;
    if (kept) {
      customerId = kept.id;
      if (!paidAt) invoiceId = (await this.billing.ensureInvoiceForPlan(tx, { tenantId: staff.tenantId, customerId, planId })).id;
    } else {
      const made = await this.customersSvc.createIn(
        tx,
        staff.tenantId,
        { fullName: r.fullName, phone: r.phone, email: r.email, address: r.address, area: r.area.slice(0, 80), planId },
        { skipCustomFields: true },
      );
      customerId = made.customer.id;
      invoiceId = made.invoice!.id;
      if (r.lat != null && r.lng != null && (r.accuracyM ?? 0) <= MAX_ACCURACY_M) {
        await tx.update(customers).set({ latitude: r.lat, longitude: r.lng, locationAccuracyM: r.accuracyM, locationSource: 'customer', locatedAt: r.createdAt }).where(eq(customers.id, customerId));
      }
      if (r.referralId) await tx.update(referrals).set({ refereeCustomerId: customerId }).where(and(eq(referrals.id, r.referralId), isNull(referrals.refereeCustomerId)));
    }

    const facts = [b.notes, r.notes && `Customer wrote: ${r.notes}`, r.altPhone && `Other phone: ${r.altPhone}`, r.preferredDate && `Preferred day: ${r.preferredDate}`, `From request ${requestRef(r.number)}`];
    const job = await this.jobsSvc.createIn(tx, staff, {
      type: 'install',
      title: `New connection: ${plan.name}`,
      description: facts.filter(Boolean).join('\n'),
      customerId,
      assigneeId: b.assigneeId ?? null,
      address: r.address && r.address !== r.area ? `${r.address}, ${r.area}` : r.area,
      scheduledStart: b.scheduledStart ?? null,
      scheduledEnd: b.scheduledEnd ?? null,
    });
    const now = new Date();
    const [request] = await tx
      .update(connectionRequests)
      .set({
        status: 'booked',
        planId,
        customerId,
        invoiceId,
        jobId: job.id,
        paidAt,
        payWhen: (await this.prefs(tx, staff.tenantId)).payWhen,
        contactedAt: r.contactedAt ?? now,
        contactedById: r.contactedById ?? staff.id,
        bookedAt: now,
        bookedById: staff.id,
        closeReason: null,
        installedSmsAt: null,
        promptState: null,
        promptAt: null,
      })
      .where(eq(connectionRequests.id, id))
      .returning();
    return { job, request, customerId, made: !kept };
  }

  /** Payment comes before the visit at this ISP: tell them now where to pay. */
  private async tellBooked(r: RequestRow, job: JobRow) {
    if (r.payWhen !== 'before_visit' || r.paidAt) return;
    const due = await this.db.tx((tx) => this.money.due(tx, r));
    if (!due) return;
    if (due.amount === 0) return this.money.useCredit(r.id, job.id);
    const day = job.scheduledStart ? ` for ${job.scheduledStart.toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' })}` : '';
    await this.sms(r.id, `booked:${r.id}:${job.id}`, ({ isp, link }) => `${isp}: your visit is booked${day}. Pay KES ${due.amount.toLocaleString('en-KE')} before we come: ${link}`);
  }

  /** Staff button: the prompt goes again to the customer's own phone. */
  async sendPrompt(staff: StaffPrincipal, id: string, key: string) {
    await this.get(staff, id);
    return this.money.pay(id, { key, staff });
  }

  // ---------------------------------------------------------------- settings and reminders

  settings(staff: StaffPrincipal) {
    return this.db.tx(async (tx) => {
      const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, staff.tenantId));
      return { ...(await this.prefs(tx, staff.tenantId)), link: tenantUrl(t.slug, '/connect') };
    });
  }

  async setSettings(staff: StaffPrincipal, prefs: ConnectionPrefs) {
    await this.db.tx((tx) => tx.update(tenantSettings).set({ connectionPrefs: prefs }).where(eq(tenantSettings.tenantId, staff.tenantId)));
    return this.settings(staff);
  }

  /** One email when a new request has waited too long in working hours. `now` is injectable for tests. */
  async remind(now = new Date()): Promise<number> {
    const waiting = await this.db.asSystem((tx) =>
      tx
        .select({ id: connectionRequests.id, tenantId: connectionRequests.tenantId, createdAt: connectionRequests.createdAt, prefs: tenantSettings.connectionPrefs })
        .from(connectionRequests)
        .innerJoin(tenantSettings, eq(tenantSettings.tenantId, connectionRequests.tenantId))
        .innerJoin(tenants, eq(tenants.id, connectionRequests.tenantId))
        .where(and(eq(connectionRequests.status, 'new'), isNull(connectionRequests.remindedAt), lte(connectionRequests.createdAt, workingCutoff(now, 1)), inArray(tenants.status, ['trial', 'active', 'past_due'])))
        .orderBy(asc(connectionRequests.createdAt))
        .limit(500),
    );
    let sent = 0;
    for (const w of waiting) {
      const hours = { ...DEFAULT_CONNECTION_PREFS, ...w.prefs }.remindAfterHours;
      if (w.createdAt > workingCutoff(now, hours)) continue;
      await runForTenant(w.tenantId, async () => {
        const [r] = await this.db.tx((tx) =>
          tx
            .update(connectionRequests)
            .set({ remindedAt: now, updatedAt: sql`${connectionRequests.updatedAt}` })
            .where(and(eq(connectionRequests.id, w.id), eq(connectionRequests.status, 'new'), isNull(connectionRequests.remindedAt)))
            .returning(),
        );
        if (!r) return;
        await this.announce(r, { hours });
        sent++;
      }).catch((err: Error) => this.logger.error({ request: w.id, err: err.message }, 'Reminder failed'));
    }
    return sent;
  }
}
