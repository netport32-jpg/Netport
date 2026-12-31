import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { AuthService } from '../auth/auth.service';
import { BillingService } from '../billing/billing.service';
import { runForTenant } from '../common/context';
import { AppError, conflict, tooMany } from '../common/errors';
import { maskPhone } from '../common/phone';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { decryptSecret } from '../common/crypto';
import { CustomerControlService } from '../customers/control/customer-control.service';
import { DatabaseService, type Tx } from '../database/database.service';
import { connectionRequests, customers, invoices, jobs, payments, subscriptions, tenants, type GatewayProvider } from '../database/schema';
import { JobsService, type JobRow } from '../jobs/jobs.service';
import { MessagingService } from '../messaging/messaging.service';
import { PayMethodsService } from '../payments/pay-methods.service';
import { PaymentHooks } from '../payments/payment-hooks';
import { toPaymentDto, type PaymentDto } from '../payments/payment.dto';
import { PaymentsService } from '../payments/payments.service';
import { QUEUES, QueueService } from '../queues/queue.service';
import { ispName } from '../tenancy/isp-name';
import { tenantUrl } from '../tenancy/portal-url';
import { payFailText, paymentWanted, requestRef, timeBackSeconds } from './connection-rules';

export type RequestRow = typeof connectionRequests.$inferSelect;
type CustomerRow = typeof customers.$inferSelect;
type InvoiceRow = typeof invoices.$inferSelect;

/** A prompt nobody answered is dead on the phone after about a minute; until then a second one could take the money twice. */
const PROMPT_ALIVE_MS = 2 * 60_000;
/** Longest one call to M-Pesa may hold a request. */
const BUSY_MS = 60_000;
const BUSY_TRIES = 20;
const BUSY_WAIT_MS = 400;
const LOGIN_LINKS_AN_HOUR = 3;
const OPEN_PAYMENT = ['pending', 'processing'] as const;
/** A visit finished longer ago than this no longer gets a surprise prompt from the clean-up job. */
const LATE_PROMPT_MS = 60 * 60_000;

const kes = (n: number) => `KES ${n.toLocaleString('en-KE')}`;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * The money side of a connection request: the one automatic prompt after the visit, paying from
 * the tracking page, noticing that the package is really paid, and the first sign-in link.
 *
 * Locks are always taken in the order job, customer, request, subscription. A payment being
 * credited already holds the customer, so nothing here may wait for a customer while holding a request.
 */
@Injectable()
export class ConnectionPaymentsService implements OnModuleInit {
  private readonly logger = new Logger(ConnectionPaymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly payments: PaymentsService,
    private readonly methods: PayMethodsService,
    private readonly hooks: PaymentHooks,
    private readonly control: CustomerControlService,
    private readonly jobsSvc: JobsService,
    private readonly messaging: MessagingService,
    private readonly auth: AuthService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.hooks.onCredited('connection-requests', async (tx, p) => {
      if (p.customerId) await this.settled(tx, p.tenantId, p.customerId);
    });
    this.jobsSvc.subscribe({
      onDone: (tx, job, signedOff) => this.visitDone(tx, job, signedOff),
      onCancelled: (tx, job) => this.visitCancelled(tx, job),
      afterDone: (job) => {
        // Never awaited: a slow queue must not slow the technician. The sweep picks up what is lost.
        if (job.type === 'install' && job.customerId) void this.later('connection-installed', { tenantId: job.tenantId, jobId: job.id }, `connect-installed:${job.id}`);
      },
    });
  }

  private async later(name: string, data: Record<string, unknown>, jobId: string, delay = 0) {
    // One attempt: a prompt must never be repeated by the queue.
    await this.queue
      .add(QUEUES.payments, name, data, { jobId, delay, attempts: 1 })
      .catch((err: Error) => this.logger.warn({ name, err: err.message }, 'Connection step kept for the next sweep'));
  }

  handle(name: string, d: Record<string, unknown>) {
    const tenantId = String(d.tenantId);
    if (name === 'connection-installed') return runForTenant(tenantId, () => this.installed(String(d.jobId)));
    if (name === 'connection-connected') return runForTenant(tenantId, () => this.welcome(String(d.requestId)));
    return Promise.resolve(null);
  }

  // ---------------------------------------------------------------- reading and locking

  /** The request with its customer locked first. Null when someone changed it in between. */
  async lock(tx: Tx, id: string): Promise<RequestRow | null> {
    const [seen] = await tx.select({ customerId: connectionRequests.customerId }).from(connectionRequests).where(eq(connectionRequests.id, id));
    if (!seen) return null;
    if (seen.customerId) await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, seen.customerId)).for('no key update');
    const [r] = await tx.select().from(connectionRequests).where(eq(connectionRequests.id, id)).for('update');
    return r;
  }

  async customerOf(tx: Tx, r: Pick<RequestRow, 'customerId'>): Promise<CustomerRow | null> {
    if (!r.customerId) return null;
    const [c] = await tx.select().from(customers).where(and(eq(customers.id, r.customerId), isNull(customers.deletedAt)));
    return c ?? null;
  }

  /** The unpaid package of this request; the newer invoice when staff changed the package since. */
  async dueInvoice(tx: Tx, r: Pick<RequestRow, 'customerId' | 'invoiceId'>): Promise<InvoiceRow | null> {
    if (!r.customerId) return null;
    const open = await this.billing.openInvoices(tx, r.customerId);
    return open.find((i) => i.id === r.invoiceId) ?? open.find((i) => i.planId && i.kind !== 'manual') ?? null;
  }

  /** What is left to pay, after the customer's own credit. */
  async due(tx: Tx, r: Pick<RequestRow, 'customerId' | 'invoiceId'>): Promise<{ invoice: InvoiceRow; amount: number } | null> {
    const invoice = await this.dueInvoice(tx, r);
    if (!invoice) return null;
    try {
      return await this.billing.toPay(tx, r.customerId!, invoice);
    } catch (err) {
      // Suspended by staff with credit that covers it: nothing to ask for, and lists must still open.
      if (err instanceof AppError) return { invoice, amount: 0 };
      throw err;
    }
  }

  /** The package invoice that was paid in full since they asked, if its time really started. */
  async paidInvoice(tx: Tx, r: Pick<RequestRow, 'customerId' | 'createdAt'>): Promise<InvoiceRow | null> {
    if (!r.customerId) return null;
    const [row] = await tx
      .select({ inv: invoices })
      .from(invoices)
      .innerJoin(subscriptions, and(eq(subscriptions.id, invoices.subscriptionId), isNotNull(subscriptions.expiresAt)))
      .where(and(eq(invoices.customerId, r.customerId), eq(invoices.status, 'paid'), isNotNull(invoices.planId), ne(invoices.kind, 'manual'), gte(invoices.paidAt, r.createdAt)))
      .orderBy(asc(invoices.paidAt))
      .limit(1);
    return row?.inv ?? null;
  }

  private async openPrompt(tx: Tx, customerId: string) {
    const [p] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.customerId, customerId), eq(payments.method, 'stk'), inArray(payments.status, [...OPEN_PAYMENT]), gt(payments.createdAt, new Date(Date.now() - PROMPT_ALIVE_MS))))
      .orderBy(desc(payments.createdAt))
      .limit(1);
    return p ?? null;
  }

  /** A prompt that may still take money. Longer than `openPrompt`: M-Pesa can answer late. */
  async paymentInProgress(tx: Tx, r: RequestRow): Promise<boolean> {
    if (r.promptBusyUntil && r.promptBusyUntil > new Date()) return true;
    if (!r.customerId) return false;
    const [p] = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.customerId, r.customerId), eq(payments.method, 'stk'), inArray(payments.status, [...OPEN_PAYMENT]), or(isNull(payments.expiresAt), gt(payments.expiresAt, new Date()))))
      .limit(1);
    return !!p;
  }

  async link(tx: Tx, r: RequestRow): Promise<string> {
    const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, r.tenantId));
    return tenantUrl(t.slug, `/track/${decryptSecret(r.tokenEnc, r.tenantId)}`);
  }

  // ---------------------------------------------------------------- the tracking page

  /** What the tracking page shows about paying; null unless payment is wanted now. */
  async block(r: RequestRow) {
    if (!paymentWanted(r)) return null;
    const found = await this.db.tx(async (tx) => {
      const customer = await this.customerOf(tx, r);
      const due = customer && (await this.due(tx, r));
      if (!customer || !due) return null;
      const [latest] = await tx.select().from(payments).where(and(eq(payments.customerId, customer.id), eq(payments.invoiceId, due.invoice.id))).orderBy(desc(payments.createdAt)).limit(1);
      return { customer, due, latest, prompting: !!(await this.openPrompt(tx, customer.id)) };
    });
    if (!found) return null;
    const { customer, due, latest, prompting } = found;
    const { mpesa, banks, gateways, otherMethods } = await this.methods.forCustomer(r.tenantId, customer);
    const byPrompt = !!mpesa?.stkEnabled;
    return {
      price: due.invoice.amount,
      due: due.amount,
      received: Math.max(0, due.invoice.amount - due.amount),
      canPay: !prompting && (byPrompt || gateways.length > 0),
      prompt: { available: byPrompt, phoneMasked: maskPhone(customer.phone) },
      latest: latest
        ? {
            id: latest.id,
            method: latest.method,
            status: latest.status,
            message: latest.status === 'failed' || latest.status === 'cancelled' || latest.status === 'expired' ? payFailText(latest.status, latest.failureReason) : null,
          }
        : null,
      gateways,
      manual:
        mpesa && mpesa.type !== 'paystack'
          ? { type: mpesa.type, paybill: mpesa.paybill, tillNumber: mpesa.tillNumber, accountReference: mpesa.accountReference, displayName: mpesa.displayName }
          : null,
      otherMethods,
      banks,
    };
  }

  // ---------------------------------------------------------------- starting a payment

  /**
   * One payment start at a time per request, on every server. The claim is a short-lived mark on
   * the row, so no database connection waits while M-Pesa answers.
   */
  private async oneAtATime<T>(id: string, work: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      const [mine] = await this.db.tx((tx) =>
        tx
          .update(connectionRequests)
          .set({ promptBusyUntil: new Date(Date.now() + BUSY_MS), updatedAt: sql`${connectionRequests.updatedAt}` })
          .where(and(eq(connectionRequests.id, id), or(isNull(connectionRequests.promptBusyUntil), lt(connectionRequests.promptBusyUntil, new Date()))))
          .returning({ id: connectionRequests.id }),
      );
      if (mine) break;
      if (i >= BUSY_TRIES) throw conflict('PROMPT_OPEN', 'A payment is being started already. Check the phone, or try again in a minute.');
      await wait(BUSY_WAIT_MS);
    }
    try {
      return await work();
    } finally {
      await this.db
        .tx((tx) => tx.update(connectionRequests).set({ promptBusyUntil: null, updatedAt: sql`${connectionRequests.updatedAt}` }).where(eq(connectionRequests.id, id)))
        .catch((err: Error) => this.logger.warn({ id, err: err.message }, 'Payment mark left to expire'));
    }
  }

  /**
   * Starts one payment for exactly what is left of this request's package. Runs outside any
   * transaction, in the tenant's scope. The same key always answers with the same payment.
   */
  private start(id: string, o: { key: string; phone?: string; staff?: StaffPrincipal; gateway?: { provider: GatewayProvider; returnOrigin: string } }): Promise<PaymentDto> {
    return this.oneAtATime(id, async () => {
      const key = `connect:${id}:${o.key}`;
      const { customer, invoice, waiting } = await this.db.tx(async (tx) => {
        const [r] = await tx.select().from(connectionRequests).where(eq(connectionRequests.id, id));
        const c = r && (await this.customerOf(tx, r));
        if (!c) throw conflict('PAYMENT_NOT_DUE', 'There is nothing to pay right now.');
        const actor = o.staff ? `staff:${o.staff.id}` : `subscriber:${c.id}`;
        const [again] = await tx.select({ invoiceId: payments.invoiceId }).from(payments).where(and(eq(payments.tenantId, r.tenantId), eq(payments.idempotencyKey, `${actor}:${key}`)));
        // Already started with this key: `initiate` answers with that payment.
        if (again) return { customer: c, invoice: again.invoiceId, waiting: null };
        const due = paymentWanted(r) ? await this.dueInvoice(tx, r) : null;
        if (!due) throw conflict('PAYMENT_NOT_DUE', 'There is nothing to pay right now.');
        const open = await this.openPrompt(tx, c.id);
        // The same phone, asked twice: show the prompt it already has.
        if (open && !o.gateway && open.invoiceId === due.id && open.phone === (o.phone ?? c.phone)) return { customer: c, invoice: due.id, waiting: open };
        if (open) throw conflict('PROMPT_OPEN', `We already sent a payment prompt to ${maskPhone(open.phone ?? c.phone)}. Enter the PIN there, or wait two minutes and try again.`);
        return { customer: c, invoice: due.id, waiting: null };
      });
      if (waiting) return toPaymentDto(waiting);
      const input = { idempotencyKey: key, invoiceId: invoice ?? undefined, ...(o.phone ? { phone: o.phone } : {}) };
      const principal: SubscriberPrincipal = {
        type: 'subscriber',
        id: customer.id,
        sessionId: 'connect',
        tenantId: customer.tenantId,
        name: customer.fullName,
        accountNumber: customer.accountNumber,
        mustChangePassword: false,
        tenantStatus: 'active',
      };
      const p = await this.payments.initiate(o.staff ?? principal, o.staff ? { ...input, customerId: customer.id } : input, o.gateway ? { gateway: o.gateway } : {});
      // Credit covered it all: no money moved, so no payment hook ran.
      if (p.status === 'success') await this.sync(id);
      return p;
    });
  }

  async pay(id: string, o: { key: string; phone?: string; staff?: StaffPrincipal }) {
    const p = await this.start(id, o);
    return { id: p.id, status: p.status, message: p.customerMessage ?? p.failureReason ?? null };
  }

  async checkout(id: string, o: { key: string; provider: GatewayProvider; returnOrigin: string }) {
    const p = await this.start(id, { key: o.key, gateway: { provider: o.provider, returnOrigin: o.returnOrigin } });
    if (!p.checkoutUrl) throw conflict('CHECKOUT_CLOSED', 'That payment page is no longer open. Start again.');
    return { id: p.id, checkoutUrl: p.checkoutUrl };
  }

  // ---------------------------------------------------------------- the visit

  /** In the job's transaction, which holds the job. */
  private async visitDone(tx: Tx, job: JobRow, signedOff: boolean): Promise<void> {
    const [seen] = await tx.select({ id: connectionRequests.id }).from(connectionRequests).where(and(eq(connectionRequests.jobId, job.id), eq(connectionRequests.status, 'booked')));
    const r = seen && (await this.lock(tx, seen.id));
    if (!r || r.status !== 'booked' || r.jobId !== job.id) return;
    const installedAt = job.completedAt ?? new Date();
    const paidAt = r.paidAt ?? (await this.paidInvoice(tx, r))?.paidAt ?? null;
    const back = paidAt ? await this.giveTimeBack(tx, r, paidAt, installedAt) : r.timeBackSeconds;
    await tx
      .update(connectionRequests)
      .set({
        status: paidAt ? 'connected' : 'installed',
        installedAt,
        paidAt,
        connectedAt: paidAt ? installedAt : null,
        timeBackSeconds: back,
        promptState: !paidAt && signedOff && r.payWhen === 'after_install' ? 'wanted' : 'skipped',
      })
      .where(eq(connectionRequests.id, r.id));
  }

  /** Paid before the visit: the days that passed without internet are added once. */
  private async giveTimeBack(tx: Tx, r: RequestRow, paidAt: Date, installedAt: Date): Promise<number> {
    if (r.timeBackSeconds !== null) return r.timeBackSeconds;
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, r.customerId!)).for('update');
    const seconds = timeBackSeconds(paidAt, installedAt);
    if (!sub?.expiresAt || sub.status === 'cancelled' || seconds < 1) return 0;
    const to = new Date(sub.expiresAt.getTime() + seconds * 1000);
    if (to <= new Date()) {
      // Only after a wait longer than the most we give back: adding days would leave them expired all the same.
      this.logger.warn({ request: r.id, tenantId: r.tenantId }, 'Paid time ended before the visit; staff must decide');
      return 0;
    }
    await this.control.addTime(tx, sub, { to, seconds }, { reason: 'correction', note: `Paid before the visit (${requestRef(r.number)}): waiting time given back`, actorId: null });
    return seconds;
  }

  private async visitCancelled(tx: Tx, job: Pick<JobRow, 'id'>): Promise<void> {
    const [seen] = await tx.select({ id: connectionRequests.id }).from(connectionRequests).where(and(eq(connectionRequests.jobId, job.id), eq(connectionRequests.status, 'booked')));
    const r = seen && (await this.lock(tx, seen.id));
    if (!r || r.status !== 'booked' || r.jobId !== job.id) return;
    await tx
      .update(connectionRequests)
      .set({ status: 'contacted', contactedAt: r.contactedAt ?? new Date(), bookedAt: null, bookedById: null, jobId: null })
      .where(eq(connectionRequests.id, r.id));
  }

  /** After the visit, once: the prompt if one is wanted, then one SMS with the link. */
  private async installed(jobId: string) {
    const [r] = await this.db.tx((tx) => tx.select({ id: connectionRequests.id }).from(connectionRequests).where(eq(connectionRequests.jobId, jobId)));
    if (r) {
      await this.afterVisit(r.id);
      // Paid before the visit: finishing it was the last step.
      await this.welcome(r.id);
    }
    return { request: r?.id ?? null };
  }

  private async afterVisit(id: string): Promise<void> {
    // Whoever moves it from 'wanted' sends the one prompt. A crash after this never sends another.
    const [mine] = await this.db.tx((tx) =>
      tx
        .update(connectionRequests)
        .set({ promptState: 'sending', promptAt: new Date() })
        .where(and(eq(connectionRequests.id, id), eq(connectionRequests.promptState, 'wanted'), eq(connectionRequests.status, 'installed'), isNull(connectionRequests.paidAt)))
        .returning(),
    );
    if (mine) {
      let sent = false;
      try {
        const p = await this.start(id, { key: `auto:${mine.jobId}` });
        sent = p.status !== 'failed' && p.status !== 'cancelled' && p.status !== 'expired';
      } catch (err) {
        // The customer opened the page and tapped Pay first: that prompt is the one.
        sent = (err as { response?: { error?: string } }).response?.error === 'PROMPT_OPEN';
        this.logger.warn({ request: id, err: (err as Error).message }, 'No automatic prompt; the SMS carries the way to pay');
      }
      await this.db.tx((tx) => tx.update(connectionRequests).set({ promptState: sent ? 'sent' : 'failed' }).where(eq(connectionRequests.id, id)));
    }
    await this.tellInstalled(id);
  }

  private async tellInstalled(id: string): Promise<void> {
    const msg = await this.db.tx(async (tx) => {
      const [r] = await tx.select().from(connectionRequests).where(eq(connectionRequests.id, id));
      if (!r || r.status !== 'installed' || r.installedSmsAt || r.promptState === 'wanted' || r.promptState === 'sending') return null;
      const c = await this.customerOf(tx, r);
      const due = c && (await this.due(tx, r));
      return c && due ? { r, c, amount: due.amount, isp: await ispName(tx, r.tenantId), link: await this.link(tx, r) } : null;
    });
    if (!msg) return;
    const { r, c, amount, isp, link } = msg;
    if (amount === 0) return void (await this.useCredit(id, r.jobId));
    let text = `${isp}: your internet is installed. Pay ${kes(amount)} to start it: ${link}`;
    if (r.promptState === 'sent') text = `${isp}: your internet is installed. We sent an M-Pesa prompt for ${kes(amount)} to your phone. Enter your PIN to start it. Prompt gone? Pay here: ${link}`;
    if (r.promptState === 'failed') {
      const { mpesa } = await this.methods.forCustomer(r.tenantId, c);
      if (mpesa?.paybill) text += ` Or use Paybill ${mpesa.paybill}, account ${c.accountNumber}.`;
      else if (mpesa?.tillNumber) text += ` Or use Till ${mpesa.tillNumber}.`;
    }
    try {
      await this.messaging.queueSms(c.phone, text, { jobId: `connect-installed:${id}:${r.jobId}`, tenantId: r.tenantId, messageClass: 'lifecycle', relatedType: 'connection_request', relatedId: id });
      await this.db.tx((tx) => tx.update(connectionRequests).set({ installedSmsAt: new Date() }).where(eq(connectionRequests.id, id)));
    } catch (err) {
      this.logger.warn({ request: id, err: (err as Error).message }, 'Installed SMS kept for the next sweep');
    }
  }

  /** Money they already have with the ISP covers the package: use it, without asking for anything. */
  async useCredit(id: string, jobId: string | null): Promise<void> {
    await this.start(id, { key: `credit:${jobId}` }).catch((err: Error) => this.logger.warn({ request: id, err: err.message }, 'Credit not used yet'));
  }

  // ---------------------------------------------------------------- paid and connected

  /** The customer is locked. Marks the request paid when the package really is, and connected when it is installed too. */
  private async settled(tx: Tx, tenantId: string, customerId: string): Promise<void> {
    const [r] = await tx
      .select()
      .from(connectionRequests)
      .where(and(eq(connectionRequests.customerId, customerId), inArray(connectionRequests.status, ['contacted', 'booked', 'installed'])))
      .orderBy(desc(connectionRequests.createdAt))
      .limit(1)
      .for('update');
    if (!r) return;
    const paidAt = r.paidAt ?? (await this.paidInvoice(tx, r))?.paidAt;
    if (!paidAt || (r.paidAt && r.status !== 'installed')) return;
    const connected = r.status === 'installed';
    await tx
      .update(connectionRequests)
      .set({ paidAt, ...(connected ? { status: 'connected' as const, connectedAt: new Date() } : {}) })
      .where(eq(connectionRequests.id, r.id));
    // A moment later, so the worker sees this transaction saved.
    if (connected) await this.later('connection-connected', { tenantId, requestId: r.id }, `connect-welcome:${r.id}`, 2_000);
  }

  private async sync(id: string): Promise<void> {
    await this.db.tx(async (tx) => {
      const [r] = await tx.select({ tenantId: connectionRequests.tenantId, customerId: connectionRequests.customerId }).from(connectionRequests).where(eq(connectionRequests.id, id));
      if (!r?.customerId) return;
      await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, r.customerId)).for('no key update');
      await this.settled(tx, r.tenantId, r.customerId);
    });
  }

  /** Once: "you are connected", with a link to choose a password. A password is never sent. */
  private async welcome(id: string) {
    const [r] = await this.db.tx((tx) =>
      tx
        .update(connectionRequests)
        .set({ welcomeSentAt: new Date() })
        .where(and(eq(connectionRequests.id, id), eq(connectionRequests.status, 'connected'), isNull(connectionRequests.welcomeSentAt)))
        .returning(),
    );
    if (r) await this.sendLoginLink(r, true);
    return { sent: !!r };
  }

  private async sendLoginLink(r: RequestRow, withEmail: boolean): Promise<void> {
    const to = await this.db.tx(async (tx) => {
      const c = await this.customerOf(tx, r);
      const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, r.tenantId));
      return c && { c, slug: t.slug, name: await ispName(tx, r.tenantId) };
    });
    if (!to) return;
    await this.auth
      .issueSubscriberSetPassword({
        tenantId: r.tenantId,
        tenantName: to.name,
        tenantSlug: to.slug,
        customerId: to.c.id,
        email: withEmail ? to.c.email : null,
        phone: to.c.phone,
        fullName: to.c.fullName,
        newConnection: true,
      })
      .catch((err: Error) => this.logger.error({ request: r.id, err: err.message }, 'Sign-in link not sent'));
  }

  async loginLink(r: RequestRow) {
    if (r.status !== 'connected') throw conflict('NOT_CONNECTED', 'You can log in once you are connected.');
    const hourAgo = sql`now() - interval '1 hour'`;
    const [ok] = await this.db.tx((tx) =>
      tx
        .update(connectionRequests)
        .set({
          loginLinks: sql`case when ${connectionRequests.loginLinksSince} > ${hourAgo} then ${connectionRequests.loginLinks} + 1 else 1 end`,
          loginLinksSince: sql`case when ${connectionRequests.loginLinksSince} > ${hourAgo} then ${connectionRequests.loginLinksSince} else now() end`,
        })
        .where(
          and(
            eq(connectionRequests.id, r.id),
            or(isNull(connectionRequests.loginLinksSince), sql`${connectionRequests.loginLinksSince} <= ${hourAgo}`, lt(connectionRequests.loginLinks, LOGIN_LINKS_AN_HOUR)),
          ),
        )
        .returning({ id: connectionRequests.id }),
    );
    if (!ok) throw tooMany('We already sent the link a few times. Check your messages, or try again in an hour.', 3600);
    await this.sendLoginLink(r, false);
    return { sent: true as const };
  }

  // ---------------------------------------------------------------- clean-up

  /** Every few minutes: finishes what a lost queue job, a restart or a credit without a payment left undone. */
  async sweep(): Promise<{ checked: number }> {
    const rows = await this.db.asSystem(async (tx) => {
      const res = await tx.execute<{ id: string; tenant_id: string; todo: string }>(sql`
        select r.id, r.tenant_id,
          case
            when r.status = 'booked' and j.status in ('done', 'cancelled') then 'job'
            when r.status = 'connected' then 'welcome'
            when r.paid_at is null and exists (
              select 1 from invoices i where i.customer_id = r.customer_id and i.status = 'paid' and i.plan_id is not null and i.kind <> 'manual' and i.paid_at >= r.created_at
            ) then 'paid'
            when r.status = 'installed' then 'visit'
          end as todo
        from connection_requests r left join jobs j on j.id = r.job_id
        where r.customer_id is not null and (
          (r.status = 'booked' and j.status in ('done', 'cancelled'))
          or (r.status = 'connected' and r.welcome_sent_at is null and r.connected_at between now() - interval '2 days' and now() - interval '1 minute')
          or (r.status = 'installed' and r.installed_sms_at is null and r.installed_at between now() - interval '2 days' and now() - interval '2 minutes'
              and (r.prompt_state <> 'sending' or r.prompt_at < now() - interval '10 minutes'))
          or (r.status in ('contacted', 'booked', 'installed') and r.paid_at is null and exists (
              select 1 from invoices i where i.customer_id = r.customer_id and i.status = 'paid' and i.plan_id is not null and i.kind <> 'manual' and i.paid_at >= r.created_at))
        )
        order by r.updated_at limit 500`);
      return res.rows;
    });
    for (const row of rows) {
      await runForTenant(row.tenant_id, () => this.heal(row.id, row.todo)).catch((err: Error) => this.logger.error({ request: row.id, todo: row.todo, err: err.message }, 'Connection request left for the next sweep'));
    }
    return { checked: rows.length };
  }

  private async heal(id: string, todo: string): Promise<void> {
    if (todo === 'welcome') return void (await this.welcome(id));
    if (todo === 'paid') return this.sync(id);
    if (todo === 'job') {
      return this.db.tx(async (tx) => {
        const [r] = await tx.select({ jobId: connectionRequests.jobId }).from(connectionRequests).where(eq(connectionRequests.id, id));
        const [job] = r?.jobId ? await tx.select().from(jobs).where(eq(jobs.id, r.jobId)).for('update') : [];
        if (job?.status === 'cancelled') await this.visitCancelled(tx, job);
        if (job?.status === 'done') await this.visitDone(tx, job, !!job.customerConfirmedAt && !!job.completedAt && Date.now() - job.completedAt.getTime() < LATE_PROMPT_MS);
      });
    }
    // Claimed long ago and never finished: nobody knows if the prompt went out, so it is not sent again.
    await this.db.tx((tx) =>
      tx
        .update(connectionRequests)
        .set({ promptState: 'failed' })
        .where(
          and(
            eq(connectionRequests.id, id),
            or(
              and(eq(connectionRequests.promptState, 'sending'), lt(connectionRequests.promptAt, new Date(Date.now() - 10 * 60_000))),
              and(eq(connectionRequests.promptState, 'wanted'), lt(connectionRequests.installedAt, new Date(Date.now() - LATE_PROMPT_MS))),
            ),
          ),
        ),
    );
    await this.afterVisit(id);
  }
}
