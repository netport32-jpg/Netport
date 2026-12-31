import { sql } from 'drizzle-orm';
import { check, date, doublePrecision, index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { customers, invoices, plans } from './billing';
import { referrals } from './marketing';
import { jobs } from './operations';
import { tenants } from './platform';
import { staffUsers, type PayWhen } from './tenancy';

export const REQUEST_STATUSES = ['new', 'contacted', 'no_coverage', 'booked', 'installed', 'connected', 'cancelled'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
/** One request at a time per phone while it is in one of these. */
export const OPEN_REQUEST_STATUSES = ['new', 'contacted', 'no_coverage', 'booked', 'installed'] as const satisfies readonly RequestStatus[];
export type RequestSource = 'referral' | 'website' | 'staff';
/** The one automatic prompt after the visit. It never goes back to 'wanted'. */
export type PromptState = 'wanted' | 'sending' | 'sent' | 'failed' | 'skipped';

/** People who asked to be connected, from the first message to the first payment. */
export const connectionRequests = pgTable(
  'connection_requests',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    source: text('source').$type<RequestSource>().notNull(),
    referralId: uuid('referral_id').references(() => referrals.id, { onDelete: 'set null' }),
    planId: uuid('plan_id').references(() => plans.id, { onDelete: 'set null' }),
    fullName: text('full_name').notNull(),
    /** E.164 without "+", like customers.phone. */
    phone: text('phone').notNull(),
    altPhone: text('alt_phone'),
    email: text('email'),
    /** Estate, building or landmark. */
    area: text('area').notNull(),
    address: text('address'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    accuracyM: integer('accuracy_m'),
    preferredDate: date('preferred_date'),
    notes: text('notes'),
    status: text('status').$type<RequestStatus>().notNull().default('new'),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    /** The first package, billed at booking. */
    invoiceId: uuid('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    /** The private tracking link: found by its hash; readable again only to send the same link by SMS. */
    tokenHash: text('token_hash').notNull(),
    tokenEnc: text('token_enc').notNull(),
    idempotencyKey: text('idempotency_key'),
    contactedAt: ts('contacted_at'),
    contactedById: uuid('contacted_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    bookedAt: ts('booked_at'),
    bookedById: uuid('booked_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    installedAt: ts('installed_at'),
    paidAt: ts('paid_at'),
    connectedAt: ts('connected_at'),
    closedAt: ts('closed_at'),
    /** For staff. The tracking page shows its own friendly text. */
    closeReason: text('close_reason'),
    /** Copied from the settings at booking. */
    payWhen: text('pay_when').$type<PayWhen>(),
    promptState: text('prompt_state').$type<PromptState>(),
    promptAt: ts('prompt_at'),
    /** Held for a moment while any prompt is started, so two taps never make two prompts. */
    promptBusyUntil: ts('prompt_busy_until'),
    /** Paid days given back because the visit came after the payment. Set once. */
    timeBackSeconds: integer('time_back_seconds'),
    linkSentAt: ts('link_sent_at'),
    installedSmsAt: ts('installed_sms_at'),
    welcomeSentAt: ts('welcome_sent_at'),
    loginLinks: integer('login_links').notNull().default(0),
    loginLinksSince: ts('login_links_since'),
    remindedAt: ts('reminded_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('connection_requests_number_uq').on(t.tenantId, t.number),
    uniqueIndex('connection_requests_token_uq').on(t.tokenHash),
    uniqueIndex('connection_requests_idempotency_uq').on(t.tenantId, t.idempotencyKey).where(sql`idempotency_key is not null`),
    uniqueIndex('connection_requests_open_phone_uq').on(t.tenantId, t.phone).where(sql`status in ('new','contacted','no_coverage','booked','installed')`),
    index('connection_requests_status_idx').on(t.tenantId, t.status, t.createdAt),
    index('connection_requests_referral_id_fk_idx').on(t.referralId),
    index('connection_requests_plan_id_fk_idx').on(t.planId),
    index('connection_requests_customer_id_fk_idx').on(t.customerId),
    index('connection_requests_job_id_fk_idx').on(t.jobId),
    index('connection_requests_invoice_id_fk_idx').on(t.invoiceId),
    index('connection_requests_contacted_by_id_fk_idx').on(t.contactedById),
    index('connection_requests_booked_by_id_fk_idx').on(t.bookedById),
    check('connection_requests_source_chk', sql`${t.source} in ('referral','website','staff')`),
    check('connection_requests_status_chk', sql`${t.status} in ('new','contacted','no_coverage','booked','installed','connected','cancelled')`),
    check('connection_requests_pay_when_chk', sql`${t.payWhen} is null or ${t.payWhen} in ('after_install','before_visit')`),
    check('connection_requests_prompt_state_chk', sql`${t.promptState} is null or ${t.promptState} in ('wanted','sending','sent','failed','skipped')`),
  ],
);
