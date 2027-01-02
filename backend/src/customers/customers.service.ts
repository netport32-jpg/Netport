import { WebhookEvents } from '../developer/webhook-events';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { quotePlanChange } from '../billing/plan-change';
import { approxDays } from '../billing/period';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  connectionRequests,
  houseMoves,
  customerPlanOverrides,
  customers,
  invoices,
  legacyPayments,
  OPEN_MOVE_STATUSES,
  OPEN_REQUEST_STATUSES,
  payments,
  plans,
  routerCpes,
  serviceAccounts,
  sessions,
  subscriptions,
  tickets,
  tenants,
  type SuspensionReason,
} from '../database/schema';
import { badRequest, conflict, notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { offsetOf, paged } from '../common/pagination';
import { AccountNoticesService } from '../auth/account-notices.service';
import { AuthService } from '../auth/auth.service';
import { BillingService, pricedPlan } from '../billing/billing.service';
import { ACTIVE_CUSTOMER } from '../billing/suspension';
import { PackageCatalogService } from '../plans/package-catalog.service';
import { AccessQueueService } from '../network/access-queue.service';
import { toPaymentDto, toInvoiceDto } from '../payments/payment.dto';
import { toRouterDto, toServiceAccountDto } from '../network/network.service';
import { toCustomerDto, toSubscriptionDto } from './customer.dto';
import { customerConds, type CustomerFilter } from './customer-filter';
import { CustomerLocationService } from './customer-location.service';
import { CustomFieldsService } from '../imports/custom-fields.service';

export interface CreateCustomerInput {
  fullName: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  area?: string | null;
  notes?: string | null;
  tags?: string[];
  planId?: string;
  customFields?: Record<string, string | number | boolean | null>;
}

/** The customer as webhooks describe it (same fields as GET /v1/customers/:id, without balance). */
export const webhookCustomer = (c: typeof customers.$inferSelect) => ({
  id: c.id,
  account_number: c.accountNumber,
  name: c.fullName,
  phone: c.phone,
  email: c.email,
  status: c.status,
  address: c.address,
  area: c.area,
});

@Injectable()
export class CustomersService {
  private readonly logger = new Logger(CustomersService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly access: AccessQueueService,
    private readonly auth: AuthService,
    private readonly catalog: PackageCatalogService,
    private readonly customFields: CustomFieldsService,
    private readonly entitlements: EntitlementsService,
    private readonly webhooks: WebhookEvents,
    private readonly locations: CustomerLocationService,
    private readonly notices: AccountNoticesService,
  ) {}

  private async tenantMeta(tenantId: string): Promise<{ name: string; slug: string }> {
    const [t] = await this.db.asSystem((tx) =>
      tx.select({ name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    );
    return { name: t?.name ?? 'your ISP', slug: t?.slug ?? '' };
  }

  private async sendSetPasswordLink(tenantId: string, customer: { id: string; email: string | null; phone: string; fullName: string }) {
    try {
      const meta = await this.tenantMeta(tenantId);
      await this.auth.issueSubscriberSetPassword({
        tenantId,
        tenantName: meta.name,
        tenantSlug: meta.slug,
        customerId: customer.id,
        email: customer.email,
        phone: customer.phone,
        fullName: customer.fullName,
      });
    } catch (err) {
      this.logger.error({ err, customerId: customer.id, tenantId }, 'Failed to issue set-password link');
    }
  }

  async list(q: { page: number; limit: number } & CustomerFilter, o: { seeHomes?: boolean } = {}) {
    return this.db.tx(async (tx) => {
      const where = and(...customerConds(q));
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(customers).leftJoin(subscriptions, eq(subscriptions.customerId, customers.id)).where(where);
      const rows = await tx
        .select({ c: customers, planName: plans.name, subStatus: subscriptions.status, expiresAt: subscriptions.expiresAt })
        .from(customers)
        .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
        .leftJoin(plans, eq(plans.id, subscriptions.planId))
        .where(where)
        .orderBy(desc(customers.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => ({
          ...toCustomerDto(r.c),
          ...(o.seeHomes ? {} : { location: null }),
          planName: r.planName,
          subscriptionStatus: r.subStatus,
          expiresAt: r.expiresAt?.toISOString() ?? null,
        })),
        total,
        q,
      );
    });
  }

  /** The areas this ISP uses, for the filter and for typing one the same way twice. */
  areas() {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({ area: sql<string>`min(btrim(${customers.area}))`, customers: sql<number>`count(*)::int` })
        .from(customers)
        .where(sql`${customers.deletedAt} is null and btrim(coalesce(${customers.area}, '')) <> ''`)
        .groupBy(sql`lower(btrim(${customers.area}))`)
        .orderBy(sql`count(*) desc`)
        .limit(300);
      return rows.sort((a, b) => a.area.localeCompare(b.area));
    });
  }

  /**
   * The customer and their first invoice, inside the caller's transaction. No message is sent: a
   * booked visit makes the customer long before they have a use for a password. Fields the ISP
   * requires on its own form cannot be asked for there, so `skipCustomFields` leaves them empty.
   */
  async createIn(tx: Tx, tenantId: string, input: CreateCustomerInput, o: { skipCustomFields?: boolean } = {}) {
    await this.entitlements.assertCanAdd(tx, tenantId, 'customers');
    const custom = o.skipCustomFields ? {} : await this.customFields.validate(tx, 'customer', input.customFields ?? {});
    const accountNumber = await this.billing.nextAccountNumber(tx, tenantId);
    const [c] = await tx
      .insert(customers)
      .values({
        tenantId,
        accountNumber,
        fullName: input.fullName,
        phone: input.phone,
        email: input.email || null,
        address: input.address ?? null,
        area: input.area ?? null,
        notes: input.notes ?? null,
        tags: input.tags ?? [],
        customFields: custom,
        status: 'pending',
      })
      .returning();
    await this.webhooks.emit(tx, tenantId, 'customer.created', webhookCustomer(c));
    const invoice = input.planId ? await this.billing.ensureInvoiceForPlan(tx, { tenantId, customerId: c.id, planId: input.planId }) : null;
    return { customer: c, invoice };
  }

  /** Staff in the console, or an API key (only the tenant is used). */
  async create(staff: Pick<StaffPrincipal, 'tenantId'>, input: CreateCustomerInput) {
    const result = await this.db.tx((tx) => this.createIn(tx, staff.tenantId, input));
    await this.sendSetPasswordLink(staff.tenantId, result.customer);
    return { ...toCustomerDto(result.customer), invoice: result.invoice ? toInvoiceDto(result.invoice) : null };
  }

  private async load(tx: Tx, id: string) {
    const [c] = await tx.select().from(customers).where(and(eq(customers.id, id), isNull(customers.deletedAt))).for('update');
    if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    return c;
  }

  async subscriptionFor(tx: Tx, customerId: string) {
    const [row] = await tx
      .select({ s: subscriptions, p: plans })
      .from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(eq(subscriptions.customerId, customerId));
    if (!row) return null;
    const [money, booked, left] = await Promise.all([this.billing.amountDue(tx, customerId), this.billing.bookedChange(tx, row.s.id), this.billing.leftToPay(tx, customerId)]);
    const [next] = booked ? await tx.select().from(plans).where(eq(plans.id, booked.toPlanId)) : [];
    return toSubscriptionDto(row.s, row.p, money, next ? { plan: next, effectiveAt: booked!.effectiveAt } : null, left);
  }

  /** What choosing `planId` would cost and when it would take effect (no side effects). */
  async previewPlanChange(tx: Tx, tenantId: string, customerId: string, planId: string, voucherCode?: string) {
    const [plan] = await tx.select().from(plans).where(and(eq(plans.id, planId), isNull(plans.deletedAt), eq(plans.isActive, true)));
    if (!plan) throw notFound('Plan', 'PLAN_NOT_FOUND');
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, customerId));
    const q = sub ? await this.billing.quoteChange(tx, sub, plan) : quotePlanChange({ current: null, target: pricedPlan(plan), expiresAt: null, live: false });
    const left = await this.billing.leftForPlan(tx, { tenantId, customerId, plan, voucherCode });
    return {
      planId: plan.id,
      mode: q.mode,
      subtotal: q.subtotal,
      credit: q.credit,
      amount: q.amount,
      /** Money off from an offer or voucher, and what the payment prompt asks for after credit and debts. */
      discount: left.discount,
      toPay: left.amount,
      toPayOutside: left.amountOutside,
      period: q.period,
      periodDays: q.period ? approxDays(q.period) : 0,
      effectiveAt: q.effectiveAt.toISOString(),
      expiresAt: q.expiresAt.toISOString(),
    };
  }

  /** Subscriber quote: only for packages their catalogue offers. */
  quotePlanChangeFor(tenantId: string, customerId: string, planId: string, voucherCode?: string) {
    return this.db.tx(async (tx) => {
      await this.load(tx, customerId);
      await this.catalog.assertPurchasable(tx, { channel: 'app', customerId }, planId);
      return this.previewPlanChange(tx, tenantId, customerId, planId, voucherCode);
    });
  }

  /** Per-customer catalogue override (§21): show only these packages, or hide these. Replaces both lists. */
  async setPlanOverrides(tenantId: string, customerId: string, input: { only: string[]; hide: string[] }) {
    const only = [...new Set(input.only)];
    const hide = [...new Set(input.hide)].filter((id) => !only.includes(id));
    return this.db.tx(async (tx) => {
      await this.load(tx, customerId);
      const ids = [...only, ...hide];
      if (ids.length) {
        const found = await tx.select({ id: plans.id }).from(plans).where(and(inArray(plans.id, ids), isNull(plans.deletedAt)));
        if (found.length !== ids.length) throw notFound('Plan', 'PLAN_NOT_FOUND');
      }
      await tx.delete(customerPlanOverrides).where(eq(customerPlanOverrides.customerId, customerId));
      const rows = [...only.map((planId) => ({ planId, kind: 'only' as const })), ...hide.map((planId) => ({ planId, kind: 'hide' as const }))];
      if (rows.length) await tx.insert(customerPlanOverrides).values(rows.map((r) => ({ ...r, tenantId, customerId })));
      return { only, hide };
    });
  }

  async planOverrides(customerId: string) {
    const rows = await this.db.tx((tx) => tx.select().from(customerPlanOverrides).where(eq(customerPlanOverrides.customerId, customerId)));
    return { only: rows.filter((r) => r.kind === 'only').map((r) => r.planId), hide: rows.filter((r) => r.kind === 'hide').map((r) => r.planId) };
  }

  /** Package change history (subscription_changes), newest first. */
  async planChanges(customerId: string) {
    return this.db.tx(async (tx) => {
      const rows = await this.billing.changesFor(tx, customerId);
      const ids = [...new Set(rows.flatMap((r) => [r.fromPlanId, r.toPlanId]).filter((x): x is string => !!x))];
      const names = new Map((ids.length ? await tx.select({ id: plans.id, name: plans.name }).from(plans).where(inArray(plans.id, ids)) : []).map((p) => [p.id, p.name]));
      return rows.map((r) => ({
        id: r.id,
        from: r.fromPlanId ? { id: r.fromPlanId, name: names.get(r.fromPlanId) ?? null } : null,
        to: { id: r.toPlanId, name: names.get(r.toPlanId) ?? null },
        mode: r.mode,
        status: r.status,
        effectiveAt: r.effectiveAt.toISOString(),
        amount: r.amount,
        credit: r.credit,
        appliedAt: r.appliedAt?.toISOString() ?? null,
        cancelledAt: r.cancelledAt?.toISOString() ?? null,
        note: r.note,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  async cancelPlanChange(tenantId: string, customerId: string, by: string) {
    return this.db.tx(async (tx) => {
      await this.load(tx, customerId);
      const r = await this.billing.cancelScheduledChange(tx, tenantId, customerId, `Booked plan change cancelled by ${by}`);
      return { ...r, subscription: await this.subscriptionFor(tx, customerId) };
    });
  }

  async detail(staff: StaffPrincipal, id: string) {
    return this.db.tx(async (tx) => {
      const [c] = await tx.select().from(customers).where(and(eq(customers.id, id), isNull(customers.deletedAt)));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const canPayments = staff.permissions.has('payments.view');
      const [pays, invs, tks, cpe, accounts, credit, subscription, legacy] = await Promise.all([
        canPayments ? tx.select().from(payments).where(eq(payments.customerId, id)).orderBy(desc(payments.createdAt)).limit(25) : Promise.resolve([]),
        tx.select().from(invoices).where(eq(invoices.customerId, id)).orderBy(desc(invoices.createdAt)).limit(25),
        staff.permissions.has('tickets.view')
          ? tx.select().from(tickets).where(eq(tickets.customerId, id)).orderBy(desc(tickets.createdAt)).limit(25)
          : Promise.resolve([]),
        tx.select().from(routerCpes).where(eq(routerCpes.customerId, id)),
        tx.select().from(serviceAccounts).where(eq(serviceAccounts.customerId, id)),
        this.billing.balance(tx, id),
        this.subscriptionFor(tx, id),
        canPayments ? tx.select().from(legacyPayments).where(eq(legacyPayments.customerId, id)).orderBy(desc(legacyPayments.paidAt)).limit(50) : Promise.resolve([]),
      ]);
      const seeHome = await this.locations.canSeeHome(tx, staff, id);
      const dto = toCustomerDto(c);
      return {
        customer: {
          ...dto,
          // The exact spot only for "See home locations" or while assigned a job/ticket here; others see the rough area.
          location: seeHome ? dto.location : null,
          locationHidden: !seeHome && !!dto.location,
          locationArea: dto.location?.area ?? null,
          locationRequestedAt: c.locationRequestedAt?.toISOString() ?? null,
        },
        subscription,
        credit,
        invoices: invs.map(toInvoiceDto),
        payments: pays.map((p) => toPaymentDto(p)),
        tickets: tks.map((t) => ({
          id: t.id,
          subject: t.subject,
          status: t.status,
          priority: t.priority,
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
        })),
        router: cpe[0] ? toRouterDto(cpe[0]) : null,
        serviceAccounts: accounts.map(toServiceAccountDto),
        /** Payment history from the old system: read-only, for statements (§25.1). */
        legacyPayments: legacy.map((p) => ({ id: p.id, amount: p.amount, paidAt: p.paidAt.toISOString(), method: p.method, reference: p.reference, note: p.note, sourceSystem: p.sourceSystem })),
      };
    });
  }

  async update(id: string, patch: Partial<Omit<CreateCustomerInput, 'planId'>>) {
    const { dto, before } = await this.db.tx(async (tx) => {
      const current = await this.load(tx, id);
      const { customFields: rawCustom, ...rest } = patch;
      const custom = rawCustom !== undefined ? await this.customFields.validate(tx, 'customer', rawCustom, current.customFields) : undefined;
      const [c] = await tx
        .update(customers)
        .set({ ...rest, ...(patch.email !== undefined ? { email: patch.email || null } : {}), ...(custom ? { customFields: custom } : {}) })
        .where(eq(customers.id, id))
        .returning();
      await this.webhooks.emit(tx, c.tenantId, 'customer.updated', { ...webhookCustomer(c), changed: Object.keys(patch) });
      return { dto: toCustomerDto(c), before: current };
    });
    this.signInChanged(before, dto);
    return dto;
  }

  /** Customers sign in with their phone or email: tell the address they had until now. */
  signInChanged(before: Pick<typeof customers.$inferSelect, 'id' | 'tenantId' | 'email' | 'phone'>, after: { email: string | null; phone: string }): void {
    const same = (before.email ?? '').toLowerCase() === (after.email ?? '').toLowerCase() && before.phone === after.phone;
    if (!same && before.email) void this.notices.changed({ type: 'subscriber', id: before.id, tenantId: before.tenantId }, 'sign_in_address', before.email);
  }

  /**
   * Manual suspend / restore by staff. `why` decides what a payment does (billing/suspension.ts);
   * suspending again changes only the reason. Restoring first uses money that waited as credit,
   * then requires a paid, unexpired period.
   */
  async setStatus(staff: Pick<StaffPrincipal, 'id' | 'tenantId'>, id: string, status: 'active' | 'suspended', reason?: string, why?: SuspensionReason) {
    return this.db.tx(async (tx) => {
      const c = await this.load(tx, id);
      const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, id)).for('update');
      const key = `manual:${staff.id}:${Date.now()}`;
      if (status === 'suspended') {
        if (!why) throw badRequest('SUSPENSION_REASON_REQUIRED', 'Choose why this customer is suspended: not paid, abuse, or another reason.');
        const already = c.status === 'suspended';
        await tx
          .update(customers)
          .set({
            status: 'suspended',
            suspensionReason: why,
            suspensionNote: reason || null,
            suspendedAt: already ? c.suspendedAt : new Date(),
            notes: reason ? `${c.notes ? `${c.notes}\n` : ''}Suspended: ${reason}` : c.notes,
          })
          .where(eq(customers.id, id));
        if (already) return toCustomerDto((await tx.select().from(customers).where(eq(customers.id, id)))[0]);
        if (sub && sub.status === 'active') await tx.update(subscriptions).set({ status: 'suspended' }).where(eq(subscriptions.id, sub.id));
        await this.access.queueCustomerAccess(tx, staff.tenantId, id, 'suspend', key, { type: 'staff', id: staff.id });
      } else {
        await tx.update(customers).set(ACTIVE_CUSTOMER).where(eq(customers.id, id));
        if (sub?.status === 'suspended' && sub.expiresAt && sub.expiresAt > new Date()) await tx.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.id, sub.id));
        const used = await this.billing.settle(tx, staff.tenantId, id, { nextPeriod: 'unless_paused' });
        const [now] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, id));
        if (now?.status === 'paused') {
          // Still on their own pause: only the suspension ends.
        } else if (!now?.expiresAt || now.expiresAt <= new Date()) {
          throw conflict('NO_PAID_PERIOD', 'This customer has no paid time remaining. Record or approve a payment to restore service.');
        } else if (!used.restoredAccess) {
          await tx.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.id, now.id));
          await this.access.queueCustomerAccess(tx, staff.tenantId, id, 'restore', key, { type: 'staff', id: staff.id });
        }
      }
      const [updated] = await tx.select().from(customers).where(eq(customers.id, id));
      await this.webhooks.emit(tx, staff.tenantId, status === 'suspended' ? 'customer.suspended' : 'customer.activated', { ...webhookCustomer(updated), reason: reason ?? null });
      return toCustomerDto(updated);
    });
  }

  /** Soft delete: frees phone/email for reuse, suspends access and revokes sessions. */
  async remove(staff: StaffPrincipal, id: string) {
    return this.db.tx(async (tx) => {
      const c = await this.load(tx, id);
      const tag = `#deleted-${c.id.slice(0, 8)}`;
      await tx
        .update(customers)
        .set({ deletedAt: new Date(), status: 'suspended', phone: `${c.phone}${tag}`, email: c.email ? `${c.email}${tag}` : null })
        .where(eq(customers.id, id));
      await tx.update(subscriptions).set({ status: 'cancelled' }).where(eq(subscriptions.customerId, id));
      // Their request to be connected ends too, and its page stops asking for money.
      await tx
        .update(connectionRequests)
        .set({ status: 'cancelled', closedAt: new Date(), closeReason: 'The customer was deleted' })
        .where(and(eq(connectionRequests.customerId, id), inArray(connectionRequests.status, [...OPEN_REQUEST_STATUSES])));
      const moving = await tx
        .update(houseMoves)
        .set({ status: 'cancelled', closedAt: new Date(), closedBy: 'system', closeReason: 'The customer was deleted' })
        .where(and(eq(houseMoves.customerId, id), inArray(houseMoves.status, [...OPEN_MOVE_STATUSES])))
        .returning({ invoiceId: houseMoves.invoiceId });
      for (const m of moving) if (m.invoiceId) await this.billing.voidInvoice(tx, m.invoiceId);
      await this.access.queueCustomerAccess(tx, staff.tenantId, id, 'suspend', `delete:${id}`, { type: 'staff', id: staff.id });
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revokedReason: 'account_deleted' })
        .where(and(eq(sessions.principalType, 'subscriber'), eq(sessions.principalId, id), isNull(sessions.revokedAt)));
      return { success: true };
    });
  }

  async changePlan(staff: StaffPrincipal, id: string, planId: string) {
    return this.db.tx(async (tx) => {
      await this.load(tx, id);
      const inv = await this.billing.ensureInvoiceForPlan(tx, { tenantId: staff.tenantId, customerId: id, planId });
      await this.billing.settle(tx, staff.tenantId, id, { nextPeriod: 'never' });
      const [fresh] = await tx.select().from(invoices).where(eq(invoices.id, inv.id));
      return toInvoiceDto(fresh);
    });
  }
}
