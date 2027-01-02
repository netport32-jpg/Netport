import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { REAL_ISPS } from './demo';
import { DatabaseService } from '../database/database.service';
import {
  auditLogs,
  platformDunningRules,
  platformInvoices,
  platformPlans,
  platformUsers,
  staffUsers,
  tenantCollectionAccounts,
  tenants,
  type PlatformBillingModel,
  type TenantPlanTier,
  type TenantStatus,
  type PlatformRole,
} from '../database/schema';
import { badRequest, conflict, notFound } from '../common/errors';
import { csvRow } from '../common/csv';
import type { PlatformOwnerPrincipal } from '../common/principal';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { waitsForSecondIsp } from '../auth/second-isp';
import { SessionService } from '../auth/session.service';
import { MessagingCreditsService } from '../messaging/messaging-credits.service';
import { MessagingService } from '../messaging/messaging.service';
import { ProvisioningService } from '../tenancy/provisioning.service';
import { env } from '../config/env';
import type { EntitlementOverrides, FeatureKey } from '../entitlements/entitlements';
import { eraseDate } from './platform-lifecycle.service';
import { SaasInvoicingService } from './saas-invoicing.service';
import { billingPeriods, computePlatformFeeKes, resolveTenantBilling, toPlatformInvoiceDto, toPlatformPlanDto } from './saas-billing.rules';

type TenantRow = typeof tenants.$inferSelect;
type InvoiceRow = typeof platformInvoices.$inferSelect;
type PlanRow = typeof platformPlans.$inferSelect;

const DAY = 86_400_000;
/** The terms and privacy policy promise this long to export or come back before the data is erased. */
const DELETED_KEPT_DAYS = 30;

export interface CreateTenantInput {
  name: string;
  slug: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  country: string;
  planTier: TenantPlanTier;
}

/**
 * Platform-owner operations. NetPort bills ISPs separately in KES; subscriber money
 * never flows through the platform. Owner requests run with RLS bypass (set by the guard).
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly db: DatabaseService,
    private readonly provisioning: ProvisioningService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
    private readonly credits: MessagingCreditsService,
    private readonly invoicing: SaasInvoicingService,
  ) {}

  // ---------- message balances ----------

  getTenantSmsBalance(tenantId: string) {
    return this.credits.getBalance(tenantId);
  }

  creditTenantSms(
    tenantId: string,
    input: { amountKes: number; note?: string; createdById?: string },
  ) {
    return this.credits.credit(tenantId, Math.round(input.amountKes * 100), {
      reason: 'topup',
      note: input.note,
      createdById: input.createdById,
    });
  }

  debitTenantSms(
    tenantId: string,
    input: { amountKes: number; note?: string; createdById?: string },
  ) {
    return this.credits.debitAdjustment(tenantId, Math.round(input.amountKes * 100), {
      note: input.note,
      createdById: input.createdById,
    });
  }

  setTenantSmsPricing(tenantId: string, patch: { priceKes?: number; lowBalanceKes?: number }) {
    return this.credits.setPricing(tenantId, patch);
  }

  smsUsage(opts: { tenantId?: string; from?: string; to?: string } = {}) {
    return this.credits.usageSummary({
      tenantId: opts.tenantId,
      from: opts.from ? new Date(opts.from) : undefined,
      to: opts.to ? new Date(opts.to) : undefined,
    });
  }

  private async plans(): Promise<Map<string, PlanRow>> {
    const rows = await this.db.tx((tx) => tx.select().from(platformPlans));
    return new Map(rows.map((p) => [p.id, p]));
  }

  async listPlans() {
    const rows = await this.db.tx((tx) => tx.select().from(platformPlans).orderBy(asc(platformPlans.sortOrder)));
    return rows.map(toPlatformPlanDto);
  }

  async updatePlan(
    id: TenantPlanTier,
    patch: {
      name?: string;
      pricePerMonth?: number;
      billingModel?: PlatformBillingModel;
      percentBps?: number;
      minimumKes?: number;
      volumeFrom?: number | null;
      volumeRateKes?: number | null;
      customerCap?: number;
      routerLimit?: number | null;
      staffLimit?: number | null;
      siteLimit?: number | null;
      featureKeys?: FeatureKey[];
      includedSmsSegments?: number;
      features?: string[];
      deployment?: PlanRow['deployment'];
      isActive?: boolean;
    },
  ) {
    const values: Partial<PlanRow> = {};
    if (patch.name !== undefined) values.name = patch.name;
    if (patch.pricePerMonth !== undefined) values.priceKes = patch.pricePerMonth;
    if (patch.billingModel !== undefined) values.billingModel = patch.billingModel;
    if (patch.percentBps !== undefined) values.percentBps = patch.percentBps;
    if (patch.minimumKes !== undefined) values.minimumKes = patch.minimumKes;
    if (patch.volumeFrom !== undefined) values.volumeFrom = patch.volumeFrom;
    if (patch.volumeRateKes !== undefined) values.volumeRateKes = patch.volumeRateKes;
    if (patch.customerCap !== undefined) values.customerCap = patch.customerCap;
    if (patch.routerLimit !== undefined) values.routerLimit = patch.routerLimit;
    if (patch.staffLimit !== undefined) values.staffLimit = patch.staffLimit;
    if (patch.siteLimit !== undefined) values.siteLimit = patch.siteLimit;
    if (patch.featureKeys !== undefined) values.featureKeys = patch.featureKeys;
    if (patch.includedSmsSegments !== undefined) values.includedSmsSegments = patch.includedSmsSegments;
    if (patch.features !== undefined) values.features = patch.features;
    if (patch.deployment !== undefined) values.deployment = patch.deployment;
    if (patch.isActive !== undefined) values.isActive = patch.isActive;
    if (Object.keys(values).length === 0) throw badRequest('EMPTY_PATCH', 'No plan fields to update');
    const [row] = await this.db.tx((tx) => tx.update(platformPlans).set(values).where(eq(platformPlans.id, id)).returning());
    if (!row) throw notFound('Plan', 'PLAN_NOT_FOUND');
    return toPlatformPlanDto(row);
  }

  /** Per-ISP exceptions to the plan (null = follow the plan again). */
  async setEntitlementOverrides(id: string, o: EntitlementOverrides | null) {
    const [t] = await this.db.tx((tx) => tx.update(tenants).set({ entitlementOverrides: o }).where(eq(tenants.id, id)).returning({ id: tenants.id }));
    if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    return this.getTenant(id);
  }

  private async tenantDtos(rows: TenantRow[]) {
    if (rows.length === 0) return [];
    const ids = rows.map((t) => t.id);
    const plans = await this.plans();
    const stats = await this.db.tx((tx) =>
      tx.execute(sql`
        select t.id,
          (select count(*)::int from customers c where c.tenant_id = t.id and c.deleted_at is null) as customer_count,
          (select count(*)::int from subscriptions s left join plans p on p.id = s.plan_id where s.tenant_id = t.id and s.status = 'active' and s.expires_at > now() and p.kind is distinct from 'hotspot') as home_active,
          (select max(paid_at) from platform_invoices i where i.tenant_id = t.id and i.status = 'paid') as last_payment_at,
          (select min(due_at) from platform_invoices i where i.tenant_id = t.id and i.status in ('open','overdue')) as next_due_at,
          (select min(due_at) from platform_invoices i where i.tenant_id = t.id and i.status = 'overdue') as oldest_overdue,
          exists (select 1 from staff_users s where s.tenant_id = t.id and ${waitsForSecondIsp(sql`s`)}) as second_isp_waiting,
          -- One person, or partners sharing a phone: shown to NetPort, never blocked.
          (select coalesce(json_agg(json_build_object('id', o.id, 'name', o.name, 'by', case when lower(o.owner_email) = lower(t.owner_email) then 'email' else 'phone' end) order by o.created_at), '[]'::json)
             from (select * from tenants x where x.id <> t.id and x.erased_at is null
                     and ((t.owner_email <> '' and lower(x.owner_email) = lower(t.owner_email)) or (t.owner_phone <> '' and x.owner_phone = t.owner_phone))
                   order by x.created_at limit 10) o) as same_owner
        from tenants t where t.id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
      `),
    );
    const byId = new Map(
      (stats.rows as { id: string; customer_count: number; home_active: number; last_payment_at: Date | null; next_due_at: Date | null; oldest_overdue: Date | null; second_isp_waiting: boolean; same_owner: { id: string; name: string; by: 'email' | 'phone' }[] }[]).map((r) => [r.id, r]),
    );
    return rows.map((t) => {
      const s = byId.get(t.id);
      const plan = plans.get(t.planTier);
      const billing = resolveTenantBilling(t, plan);
      const overdue = s?.oldest_overdue ? Math.floor((Date.now() - new Date(s.oldest_overdue).getTime()) / DAY) : undefined;
      const nextInvoiceAt = s?.next_due_at ?? billingPeriods(t).current.end;
      // MRR estimate: flat uses rate; per-customer models use today's active customers; a percentage is unknown until the month closes.
      const mrrEstimate =
        billing.model === 'flat_monthly' || billing.model === 'active_plus_hotspot'
          ? s?.customer_count || billing.model === 'flat_monthly'
            ? computePlatformFeeKes({ ...billing, activeSubscribers: 0, collectionsKes: 0, homeSubscribers: s?.home_active ?? 0 })
            : 0
          : billing.model === 'per_active_subscriber'
            ? billing.rateKes * (s?.customer_count ?? 0)
            : 0;
      return {
        id: t.id,
        slug: t.slug,
        name: t.name,
        ownerName: t.ownerName,
        ownerEmail: t.ownerEmail,
        ownerPhone: t.ownerPhone,
        country: t.country,
        status: t.status,
        planTier: t.planTier,
        pendingPlanTier: t.pendingPlanTier ?? undefined,
        billingPeriodEnd: t.billingPeriodEnd?.toISOString(),
        deployment: plan?.deployment ?? 'shared',
        billingModel: billing.model,
        billingRateKes: billing.rateKes,
        billingPercentBps: billing.percentBps,
        billingOverrideActive: billing.overrideActive,
        billingModelOverride: t.billingModelOverride ?? null,
        billingOverrideUntil: t.billingOverrideUntil?.toISOString() ?? null,
        customPlanName: t.customPlanName ?? null,
        customTerms: t.customTerms ?? null,
        billingRateKesOverride: t.billingRateKesOverride ?? null,
        billingPercentBpsOverride: t.billingPercentBpsOverride ?? null,
        customerCount: s?.customer_count ?? 0,
        mrrKes: !t.demoSince && (t.status === 'active' || t.status === 'past_due') ? mrrEstimate : 0,
        lastPaymentAt: s?.last_payment_at ? new Date(s.last_payment_at).toISOString() : undefined,
        nextInvoiceAt: new Date(nextInvoiceAt).toISOString(),
        demoSince: t.demoSince?.toISOString() ?? null,
        demoReason: t.demoReason,
        demoByName: t.demoByName,
        demoSmsNumbers: t.demoSmsNumbers,
        demoRequest: t.demoRequest ?? null,
        daysOverdue: overdue && overdue > 0 ? overdue : undefined,
        trialEndsAt: t.trialEndsAt?.toISOString(),
        emailVerified: !!t.emailVerifiedAt,
        secondIspWaiting: s?.second_isp_waiting ?? false,
        sameOwner: s?.same_owner ?? [],
        suspendedReason: t.suspendedReason ?? undefined,
        suspendedAt: t.suspendedAt?.toISOString(),
        scheduledPurgeAt: eraseDate(t.scheduledPurgeAt)?.toISOString(),
        createdAt: t.createdAt.toISOString(),
        deletedAt: t.deletedAt?.toISOString(),
        /** The owner asked to close the account: when it closes, and when it did. */
        closingAt: t.closingAt?.toISOString() ?? null,
        closedAt: t.closedAt?.toISOString() ?? null,
        notes: t.notes ?? undefined,
      };
    });
  }

  async listTenants(q: { status?: TenantStatus; search?: string; includeDeleted?: boolean }) {
    const conds: SQL[] = [];
    conds.push(q.includeDeleted ? isNull(tenants.erasedAt) : isNull(tenants.deletedAt));
    if (q.status) conds.push(eq(tenants.status, q.status));
    if (q.search) {
      const s = `%${q.search.trim()}%`;
      conds.push(or(ilike(tenants.name, s), ilike(tenants.slug, s), ilike(tenants.ownerEmail, s))!);
    }
    const rows = await this.db.tx((tx) => tx.select().from(tenants).where(conds.length ? and(...conds) : undefined).orderBy(desc(tenants.createdAt)).limit(1000));
    return this.tenantDtos(rows);
  }

  async getTenant(id: string) {
    const [t] = await this.db.tx((tx) => tx.select().from(tenants).where(eq(tenants.id, id)));
    if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    const dto = (await this.tenantDtos([t]))[0];
    // Sanitized collection summary only — never keys, secrets, passkeys, or webhook tokens.
    const [acct] = await this.db.tx((tx) =>
      tx
        .select({
          type: tenantCollectionAccounts.type,
          shortcode: tenantCollectionAccounts.shortcode,
          collectionMode: tenantCollectionAccounts.collectionMode,
          credentialMode: tenantCollectionAccounts.credentialMode,
          consumerKeyEnc: tenantCollectionAccounts.consumerKeyEnc,
          consumerSecretEnc: tenantCollectionAccounts.consumerSecretEnc,
          passkeyEnc: tenantCollectionAccounts.passkeyEnc,
          isActive: tenantCollectionAccounts.isActive,
        })
        .from(tenantCollectionAccounts)
        .where(and(eq(tenantCollectionAccounts.tenantId, id), eq(tenantCollectionAccounts.isDefault, true)))
        .limit(1),
    );
    if (!acct) {
      return {
        ...dto,
        collectionMode: null,
        instrument: null,
        shortcodeLast4: null,
        credentialStatus: 'none' as const,
      };
    }
    const hasTenantApp = !!(acct.consumerKeyEnc && acct.consumerSecretEnc);
    const hasPasskey = !!acct.passkeyEnc;
    const credentialStatus =
      !acct.isActive
        ? ('inactive' as const)
        : acct.credentialMode === 'platform_app'
          ? ('platform_app' as const)
          : hasTenantApp && (acct.collectionMode !== 'stk_live' || hasPasskey)
            ? ('configured' as const)
            : hasTenantApp
              ? ('partial' as const)
              : ('missing' as const);
    return {
      ...dto,
      collectionMode: acct.collectionMode,
      instrument: acct.type,
      shortcodeLast4: acct.shortcode?.slice(-4) ?? null,
      credentialStatus,
    };
  }

  /** Provision a tenant and email the owner an invitation to set their password. */
  async createTenant(owner: PlatformOwnerPrincipal, input: CreateTenantInput) {
    const res = await this.provisioning.provision({ ...input });
    await this.auth.createInvite({
      principalType: 'staff',
      principalId: res.ownerStaffId,
      tenantId: res.tenantId,
      email: input.ownerEmail,
      inviterName: owner.name,
      workspaceName: input.name,
      invitedByType: 'platform_owner',
      invitedById: owner.id,
    });
    return this.getTenant(res.tenantId);
  }

  /** Lets an owner whose email already has an ISP open this one too: they get an invitation, which also confirms the email. */
  async allowSecondIsp(owner: PlatformOwnerPrincipal, id: string) {
    const res = await this.db.tx((tx) =>
      tx.execute(sql`select s.id, s.email, t.name from staff_users s join tenants t on t.id = s.tenant_id where t.id = ${id} and t.deleted_at is null and ${waitsForSecondIsp(sql`s`)} limit 1`),
    );
    const [s] = res.rows as { id: string; email: string; name: string }[];
    if (!s) throw badRequest('NOT_WAITING', 'This ISP is not waiting for approval');
    await this.auth.createInvite({
      principalType: 'staff',
      principalId: s.id,
      tenantId: id,
      email: s.email,
      inviterName: owner.name,
      workspaceName: s.name,
      invitedByType: 'platform_owner',
      invitedById: owner.id,
    });
    return this.getTenant(id);
  }

  async updateTenant(id: string, patch: Partial<Pick<TenantRow, 'name' | 'ownerName' | 'ownerEmail' | 'ownerPhone' | 'country' | 'notes'>>) {
    const [t] = await this.db.tx((tx) => tx.update(tenants).set(patch).where(eq(tenants.id, id)).returning({ id: tenants.id }));
    if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    return this.getTenant(id);
  }

  async changePlan(id: string, planTier: TenantPlanTier) {
    const plans = await this.plans();
    if (!plans.has(planTier)) throw badRequest('PLAN_NOT_FOUND', 'Unknown plan');
    const [t] = await this.db.tx((tx) => tx.update(tenants).set({ planTier }).where(eq(tenants.id, id)).returning({ id: tenants.id }));
    if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    return this.getTenant(id);
  }

  /** Set or clear per-tenant SaaS pricing overrides (catalogue remains the default). */
  async setBillingOverride(
    id: string,
    input: {
      billingModel: PlatformBillingModel | null;
      rateKes: number | null;
      percentBps: number | null;
      until?: string | null;
      customPlanName?: string | null;
      customTerms?: string | null;
    },
  ) {
    const clear = input.billingModel === null && input.rateKes === null && input.percentBps === null;
    if (!clear && input.until && new Date(input.until) <= new Date()) throw badRequest('UNTIL_IN_PAST', 'The end date must be in the future');
    const [t] = await this.db.tx((tx) =>
      tx
        .update(tenants)
        .set({
          billingModelOverride: clear ? null : input.billingModel,
          billingRateKesOverride: clear ? null : input.rateKes,
          billingPercentBpsOverride: clear ? null : input.percentBps,
          billingOverrideUntil: clear || !input.until ? null : new Date(input.until),
          ...(input.customPlanName !== undefined ? { customPlanName: input.customPlanName || null } : {}),
          ...(input.customTerms !== undefined ? { customTerms: input.customTerms || null } : {}),
        })
        .where(eq(tenants.id, id))
        .returning({ id: tenants.id }),
    );
    if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    return this.getTenant(id);
  }

  async setStatus(id: string, status: TenantStatus, reason?: string) {
    const [t] = await this.db.tx((tx) =>
      tx
        .update(tenants)
        .set({
          status,
          suspendedReason: status === 'suspended' ? (reason ?? null) : null,
          // Keeps the first date when it was already suspended; a reactivated ISP is never purged.
          ...(status === 'suspended' ? { suspendedAt: sql`coalesce(${tenants.suspendedAt}, now())` } : { suspendedAt: null, scheduledPurgeAt: null }),
        })
        .where(and(eq(tenants.id, id), isNull(tenants.deletedAt), isNull(tenants.closedAt)))
        .returning({ id: tenants.id }),
    );
    if (!t) {
      // Also checks that the ISP exists. A closed one comes back only through its closing request.
      if ((await this.getTenant(id)).closedAt) throw conflict('TENANT_CLOSED', 'The owner closed this account. Use Open again under Accounts being closed.');
      throw notFound('Tenant', 'TENANT_NOT_FOUND');
    }
    return this.getTenant(id);
  }

  /** Closes the ISP at once. It can be restored for 30 days; then the lifecycle job erases it, unless erasing is paused. */
  async deleteTenant(id: string) {
    const eraseAt = new Date(Date.now() + DELETED_KEPT_DAYS * DAY);
    const staff = await this.db.tx(async (tx) => {
      const [t] = await tx
        .update(tenants)
        .set({ deletedAt: new Date(), status: 'cancelled', scheduledPurgeAt: eraseAt })
        .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
        .returning({ id: tenants.id });
      if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
      return tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.tenantId, id));
    });
    for (const s of staff) await this.sessions.revokeAllFor('staff', s.id, 'tenant_deleted');
    return { success: true, eraseAt: eraseDate(eraseAt)?.toISOString() ?? null };
  }

  /** Undo a delete within the 30 days. Unpaid bills pause it again by the usual rules. */
  async restoreTenant(id: string) {
    const [t] = await this.db.tx((tx) =>
      tx
        .update(tenants)
        .set({
          deletedAt: null,
          scheduledPurgeAt: null,
          suspendedAt: null,
          suspendedReason: null,
          // One whose owner had closed it stays closed.
          status: sql`case when ${tenants.closedAt} is not null then 'suspended' when ${tenants.trialEndsAt} > now() then 'trial' else 'active' end`,
        })
        .where(and(eq(tenants.id, id), isNotNull(tenants.deletedAt), isNull(tenants.erasedAt)))
        .returning({ id: tenants.id }),
    );
    if (!t) throw notFound('Deleted ISP', 'TENANT_NOT_FOUND');
    return this.getTenant(id);
  }

  async listTenantUsers(tenantId: string) {
    const rows = await this.db.tx((tx) => tx.select().from(staffUsers).where(eq(staffUsers.tenantId, tenantId)).orderBy(desc(staffUsers.isOwner), asc(staffUsers.fullName)));
    return rows.map((s) => ({
      id: s.id,
      tenantId: s.tenantId,
      fullName: s.fullName,
      email: s.email,
      role: s.isOwner ? 'owner' : 'staff',
      status: s.status,
      lastActiveAt: (s.lastSeenAt ?? s.lastLoginAt)?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
    }));
  }

  async exportTenantsCsv(): Promise<string> {
    const rows = await this.listTenants({});
    const header = ['Tenant', 'Slug', 'Country', 'Owner', 'Email', 'Phone', 'Plan', 'Status', 'Customers', 'MRR KES', 'Last paid', 'Next invoice', 'Created'];
    return [
      csvRow(header),
      ...rows.map((t) =>
        csvRow([t.name, t.slug, t.country, t.ownerName, t.ownerEmail, t.ownerPhone, t.planTier, t.status, t.customerCount, t.mrrKes, t.lastPaymentAt, t.nextInvoiceAt, t.createdAt]),
      ),
    ].join('\n');
  }

  // ---------------- Invoices ----------------

  async listInvoices(q: { tenantId?: string; status?: InvoiceRow['status'] }) {
    const rows = await this.db.tx((tx) =>
      tx
        .select({ i: platformInvoices, tenantName: tenants.name })
        .from(platformInvoices)
        .innerJoin(tenants, eq(tenants.id, platformInvoices.tenantId))
        .where(and(q.tenantId ? eq(platformInvoices.tenantId, q.tenantId) : undefined, q.status ? eq(platformInvoices.status, q.status) : undefined))
        .orderBy(desc(platformInvoices.issuedAt))
        .limit(1000),
    );
    return rows.map((r) => toPlatformInvoiceDto(r.i, r.tenantName));
  }

  async createInvoice(tenantId: string, input: { amountKes?: number; dueInDays?: number; notes?: string }) {
    return this.db.tx(async (tx) => {
      const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
      if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
      if (t.demoSince) throw conflict('DEMO_ISP', 'A demo ISP is never billed.');
      const [plan] = await tx.select().from(platformPlans).where(eq(platformPlans.id, t.planTier));
      const billing = resolveTenantBilling(t, plan);
      const now = new Date();
      const periodEnd = new Date(now.getTime() + 30 * DAY);
      let amountKes = input.amountKes;
      let basis: Record<string, unknown> | null = null;
      if (amountKes === undefined) {
        const used = await this.invoicing.basis(tx, tenantId, new Date(now.getTime() - 30 * DAY), now);
        amountKes = computePlatformFeeKes({ ...billing, ...used });
        basis = {
          model: billing.model,
          rateKes: billing.rateKes,
          percentBps: billing.percentBps,
          minimumKes: billing.minimumKes || undefined,
          volume: billing.volume ?? undefined,
          ...used,
          note:
            billing.model === 'percent_of_collections'
              ? 'SaaS fee invoiced separately; subscriber M-Pesa settled to ISP Paybill (not skimmed).'
              : undefined,
        };
      }

      const [inv] = await tx
        .insert(platformInvoices)
        .values({
          tenantId,
          number: await this.invoicing.nextNumber(tx, now),
          amountKes: amountKes ?? 0,
          billingModel: billing.model,
          billingBasis: basis,
          status: 'open',
          periodStart: now,
          periodEnd,
          issuedAt: now,
          dueAt: new Date(now.getTime() + (input.dueInDays ?? 7) * DAY),
          notes: input.notes ?? null,
        })
        .returning();
      return toPlatformInvoiceDto(inv, t.name);
    });
  }

  async voidInvoice(id: string) {
    return this.db.tx(async (tx) => {
      const [inv] = await tx
        .update(platformInvoices)
        .set({ status: 'void' })
        .where(and(eq(platformInvoices.id, id), inArray(platformInvoices.status, ['open', 'overdue', 'draft'])))
        .returning();
      if (!inv) throw conflict('INVOICE_NOT_VOIDABLE', 'Invoice not found or already settled');
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, inv.tenantId));
      return toPlatformInvoiceDto(inv, t?.name ?? '');
    });
  }

  /** Marks due invoices overdue and moves their tenants to past_due. */
  private async markOverdue() {
    await this.db.tx(async (tx) => {
      const overdue = await tx
        .update(platformInvoices)
        .set({ status: 'overdue' })
        .where(and(eq(platformInvoices.status, 'open'), lt(platformInvoices.dueAt, new Date())))
        .returning({ tenantId: platformInvoices.tenantId });
      const ids = [...new Set(overdue.map((o) => o.tenantId))];
      if (ids.length) await tx.update(tenants).set({ status: 'past_due' }).where(and(inArray(tenants.id, ids), eq(tenants.status, 'active')));
    });
  }

  async runAutoSuspend(graceDays: number) {
    await this.markOverdue();
    const cutoff = new Date(Date.now() - graceDays * DAY);
    const suspended = await this.db.tx(async (tx) => {
      const rows = await tx
        .selectDistinct({ id: tenants.id })
        .from(tenants)
        .innerJoin(platformInvoices, eq(platformInvoices.tenantId, tenants.id))
        .where(and(eq(tenants.status, 'past_due'), eq(platformInvoices.status, 'overdue'), lt(platformInvoices.dueAt, cutoff)));
      if (rows.length === 0) return [] as string[];
      await tx
        .update(tenants)
        .set({ status: 'suspended', suspendedAt: new Date(), suspendedReason: `Platform invoice overdue more than ${graceDays} days` })
        .where(inArray(tenants.id, rows.map((r) => r.id)));
      return rows.map((r) => r.id);
    });
    for (const id of suspended) {
      await this.audit.record({ action: 'billing.auto_suspend', targetType: 'tenant', targetId: id, tenantId: id, scope: 'platform', metadata: { graceDays } });
    }
    return { suspended: await this.tenantDtos(suspended.length ? await this.db.tx((tx) => tx.select().from(tenants).where(inArray(tenants.id, suspended))) : []) };
  }

  // ---------------- Dunning ----------------

  async listDunningRules() {
    const rows = await this.db.tx((tx) => tx.select().from(platformDunningRules).orderBy(asc(platformDunningRules.daysOverdue)));
    return rows.map((r) => ({ id: r.id, name: r.name, daysOverdue: r.daysOverdue, channel: r.channel, action: r.action, enabled: r.enabled }));
  }

  async upsertDunningRule(rule: { id?: string; name: string; daysOverdue: number; channel: 'email' | 'sms' | 'in_app'; action: 'remind' | 'warn' | 'suspend'; enabled: boolean }) {
    const { id, ...values } = rule;
    await this.db.tx(async (tx) => {
      if (id) {
        const res = await tx.update(platformDunningRules).set(values).where(eq(platformDunningRules.id, id)).returning({ id: platformDunningRules.id });
        if (!res.length) throw notFound('Dunning rule');
      } else {
        await tx.insert(platformDunningRules).values(values);
      }
    });
    return this.listDunningRules();
  }

  async deleteDunningRule(id: string) {
    await this.db.tx((tx) => tx.delete(platformDunningRules).where(eq(platformDunningRules.id, id)));
    return this.listDunningRules();
  }

  /** Applies the highest matching enabled rule to each overdue invoice (one action per invoice per run). */
  async runDunning() {
    await this.markOverdue();
    const rules = (await this.listDunningRules()).filter((r) => r.enabled).sort((a, b) => b.daysOverdue - a.daysOverdue);
    const overdue = await this.db.tx((tx) =>
      tx
        .select({ i: platformInvoices, t: tenants })
        .from(platformInvoices)
        .innerJoin(tenants, eq(tenants.id, platformInvoices.tenantId))
        .where(and(eq(platformInvoices.status, 'overdue'), isNull(tenants.deletedAt))),
    );
    let actions = 0;
    for (const { i, t } of overdue) {
      const days = Math.floor((Date.now() - i.dueAt.getTime()) / DAY);
      const rule = rules.find((r) => days >= r.daysOverdue);
      if (!rule) continue;
      actions++;
      if (rule.action === 'suspend') {
        if (t.status !== 'suspended') await this.setStatus(t.id, 'suspended', `Dunning: ${rule.name} (${days}d overdue)`);
      } else if (rule.channel === 'email') {
        await this.messaging.queueEmail(
          {
            to: t.ownerEmail,
            subject: `${rule.action === 'warn' ? 'Action required' : 'Reminder'}: NetPort invoice ${i.number} is ${days} days overdue`,
            text: `Hello ${t.ownerName},\n\nInvoice ${i.number} for KES ${i.amountKes.toLocaleString('en-KE')} was due on ${i.dueAt.toDateString()}.\nPlease settle it to avoid interruption of your NetPort workspace.\n\n${env.PUBLIC_APP_URL}`,
          },
          `dunning:${i.id}:${rule.id}`,
          { urgent: true },
        );
      } else if (rule.channel === 'sms') {
        await this.messaging.queueSms(t.ownerPhone, `NetPort: invoice ${i.number} (KES ${i.amountKes}) is ${days} days overdue. Please pay to avoid suspension.`, {
          jobId: `dunning:${i.id}:${rule.id}`,
          tenantId: t.id,
          messageClass: 'platform',
          platformPaid: true,
          relatedType: 'platform_invoice',
          relatedId: i.id,
        });
      }
      await this.audit.record({ action: `dunning.${rule.action}`, targetType: 'platform_invoice', targetId: i.id, tenantId: t.id, scope: 'platform', metadata: { rule: rule.name, days } });
    }
    return { actions };
  }

  // ---------------- Audit / metrics / owners ----------------

  async listAudit(limit: number) {
    const rows = await this.db.tx((tx) =>
      tx
        .select({ a: auditLogs, tenantName: tenants.name })
        .from(auditLogs)
        .leftJoin(tenants, eq(tenants.id, auditLogs.tenantId))
        .where(eq(auditLogs.scope, 'platform'))
        .orderBy(desc(auditLogs.createdAt))
        .limit(limit),
    );
    return rows.map(({ a, tenantName }) => ({
      id: a.id,
      action: a.action,
      tenantId: a.tenantId ?? undefined,
      tenantName: tenantName ?? undefined,
      actorName: a.actorName,
      detail: [a.targetType, a.targetId].filter(Boolean).join(' ') + (a.metadata ? ` ${JSON.stringify(a.metadata)}` : ''),
      createdAt: a.createdAt.toISOString(),
    }));
  }

  /**
   * Cross-tenant security events for the platform owner console.
   * Includes failed logins, lockouts, and webhook anomalies (`security.*` actions).
   */
  async listSecurityEvents(limit: number) {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ a: auditLogs, tenantName: tenants.name })
        .from(auditLogs)
        .leftJoin(tenants, eq(tenants.id, auditLogs.tenantId))
        .where(sql`${auditLogs.action} like 'security.%'`)
        .orderBy(desc(auditLogs.createdAt))
        .limit(limit),
    );
    return rows.map(({ a, tenantName }) => ({
      id: a.id,
      action: a.action,
      scope: a.scope,
      tenantId: a.tenantId ?? undefined,
      tenantName: tenantName ?? undefined,
      actorName: a.actorName,
      ip: a.ip ?? undefined,
      detail: [a.targetType, a.targetId].filter(Boolean).join(' ') + (a.metadata ? ` ${JSON.stringify(a.metadata)}` : ''),
      createdAt: a.createdAt.toISOString(),
    }));
  }

  async metrics() {
    const live = (await this.listTenants({})).filter((t) => !t.demoSince);
    const [money] = (
      await this.db.tx((tx) =>
        tx.execute(sql`
          select
            coalesce(sum(amount_kes) filter (where status = 'paid' and paid_at >= date_trunc('month', now() at time zone 'Africa/Nairobi') at time zone 'Africa/Nairobi'), 0)::int as collected,
            coalesce(sum(amount_kes) filter (where status in ('open','overdue') and exists (select 1 from tenants t where t.id = tenant_id and t.deleted_at is null)), 0)::int as outstanding
          from platform_invoices where tenant_id in ${REAL_ISPS}
        `),
      )
    ).rows as { collected: number; outstanding: number }[];
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const mrrKes = live.reduce((s, t) => s + t.mrrKes, 0);
    const [churned] = (
      await this.db.tx((tx) =>
        tx.execute(sql`select count(*)::int as n from tenants where status = 'cancelled' and demo_since is null and updated_at >= ${monthStart} and created_at < ${monthStart}`),
      )
    ).rows as { n: number }[];
    return {
      tenantsTotal: live.length,
      tenantsActive: live.filter((t) => t.status === 'active').length,
      tenantsTrial: live.filter((t) => t.status === 'trial').length,
      tenantsPastDue: live.filter((t) => t.status === 'past_due').length,
      tenantsSuspended: live.filter((t) => t.status === 'suspended').length,
      mrrKes,
      arrKes: mrrKes * 12,
      outstandingKes: money.outstanding,
      collectedThisMonthKes: money.collected,
      newSignupsThisMonth: live.filter((t) => new Date(t.createdAt) >= monthStart).length,
      churnedThisMonth: churned.n,
      endCustomersTotal: live.reduce((s, t) => s + t.customerCount, 0),
    };
  }

  async listOwners() {
    const rows = await this.db.tx((tx) => tx.select().from(platformUsers).orderBy(asc(platformUsers.createdAt)));
    return rows.map((u) => ({ id: u.id, email: u.email, fullName: u.fullName, status: u.status, lastLoginAt: u.lastLoginAt?.toISOString() ?? null, createdAt: u.createdAt.toISOString() }));
  }

  async inviteOwner(actor: PlatformOwnerPrincipal, input: { email: string; fullName: string; role?: PlatformRole }) {
    const [u] = await this.db.tx((tx) => tx.insert(platformUsers).values({ email: input.email, fullName: input.fullName, role: input.role ?? 'viewer', status: 'invited' }).returning());
    await this.auth.createInvite({
      principalType: 'platform_owner',
      principalId: u.id,
      tenantId: null,
      email: u.email,
      inviterName: actor.name,
      workspaceName: 'NetPort Platform',
      invitedByType: 'platform_owner',
      invitedById: actor.id,
    });
    return { id: u.id, email: u.email, fullName: u.fullName, role: u.role, status: u.status };
  }
}
