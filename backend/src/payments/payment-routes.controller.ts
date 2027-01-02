import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { and, asc, eq, gte, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, RequirePermissions } from '../common/decorators';
import { notFound, unprocessable } from '../common/errors';
import { zBody } from '../common/zod.pipe';
import { DatabaseService } from '../database/database.service';
import { customers, payments } from '../database/schema/billing';
import { nasDevices, sites } from '../database/schema/network';
import { tenantCollectionAccounts } from '../database/schema/tenancy';
import { incomeAmount, isIncome } from './income';

const routeSchema = z
  .object({
    target: z.enum(['site', 'router', 'customer']),
    id: z.uuid(),
    /** null clears the override so the next rule in the chain applies. */
    collectionAccountId: z.uuid().nullable(),
  })
  .strict();

const collectionsSchema = z
  .object({
    groupBy: z.enum(['account', 'router', 'site']).default('account'),
    from: z.iso.date(),
    to: z.iso.date(),
  })
  .strict()
  .refine((q) => q.from <= q.to, { message: 'from must be on or before to', path: ['from'] });

const TARGETS = { site: sites, router: nasDevices, customer: customers } as const;

/** Payment routing (MASTER_PLAN §4.7): which ISP account each site, router or customer collects into. */
@Controller('payments')
export class PaymentRoutesController {
  constructor(private readonly db: DatabaseService) {}

  /** The whole routing table in one read: accounts, sites, routers and how many customers override. */
  @RequirePermissions('settings.payments')
  @Get('routes')
  routes() {
    return this.db.tx(async (tx) => {
      const [accounts, siteRows, routerRows, [overrides]] = await Promise.all([
        tx
          .select({
            id: tenantCollectionAccounts.id,
            displayName: tenantCollectionAccounts.displayName,
            type: tenantCollectionAccounts.type,
            shortcode: tenantCollectionAccounts.shortcode,
            tillNumber: tenantCollectionAccounts.tillNumber,
            isDefault: tenantCollectionAccounts.isDefault,
            isActive: tenantCollectionAccounts.isActive,
          })
          .from(tenantCollectionAccounts)
          .orderBy(asc(tenantCollectionAccounts.createdAt)),
        tx.select({ id: sites.id, name: sites.name, collectionAccountId: sites.collectionAccountId }).from(sites).orderBy(asc(sites.name)),
        tx
          .select({ id: nasDevices.id, name: nasDevices.name, siteId: nasDevices.siteId, collectionAccountId: nasDevices.collectionAccountId })
          .from(nasDevices)
          .orderBy(asc(nasDevices.name)),
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(customers)
          .where(and(isNotNull(customers.collectionAccountId), isNull(customers.deletedAt))),
      ]);
      return { accounts, sites: siteRows, routers: routerRows, customerOverrides: overrides.n };
    });
  }

  @RequirePermissions('settings.payments')
  @Audit('payment_route.set', 'payment_route')
  @Put('routes')
  setRoute(@Body(zBody(routeSchema)) b: z.infer<typeof routeSchema>) {
    return this.db.tx(async (tx) => {
      if (b.collectionAccountId) {
        // RLS-scoped: another ISP's account id is simply not found.
        const [acc] = await tx
          .select({ isActive: tenantCollectionAccounts.isActive })
          .from(tenantCollectionAccounts)
          .where(eq(tenantCollectionAccounts.id, b.collectionAccountId));
        if (!acc) throw notFound('Collection account', 'COLLECTION_ACCOUNT_NOT_FOUND');
        if (!acc.isActive) throw unprocessable('COLLECTION_ACCOUNT_INACTIVE', 'Turn this account on before routing payments to it.');
      }
      const table = TARGETS[b.target];
      const [row] = await tx
        .update(table)
        .set({ collectionAccountId: b.collectionAccountId })
        .where(eq(table.id, b.id))
        .returning({ id: table.id, collectionAccountId: table.collectionAccountId });
      if (!row) throw notFound(b.target === 'router' ? 'Router' : b.target === 'site' ? 'Site' : 'Customer', 'ROUTE_TARGET_NOT_FOUND');
      return { target: b.target, ...row };
    });
  }

  /**
   * Money received in a date range (Nairobi days, inclusive), split by account, router or site:
   * what co-owned towers and partners need to settle up. Counted as in every income report.
   */
  @RequirePermissions('payments.view')
  @Get('collections')
  collections(@Query(zBody(collectionsSchema)) q: z.infer<typeof collectionsSchema>) {
    const from = new Date(`${q.from}T00:00:00+03:00`);
    const to = new Date(new Date(`${q.to}T00:00:00+03:00`).getTime() + 86_400_000);
    const received = sql<number>`coalesce(sum(${incomeAmount('payments')}), 0)::int`;
    const count = sql<number>`count(*)::int`;
    const window = and(isIncome('payments'), gte(payments.paidAt, from), lt(payments.paidAt, to));

    return this.db.tx(async (tx) => {
      const rows =
        q.groupBy === 'account'
          ? await tx
              .select({ key: payments.collectionAccountId, label: tenantCollectionAccounts.displayName, received, count })
              .from(payments)
              .leftJoin(tenantCollectionAccounts, eq(tenantCollectionAccounts.id, payments.collectionAccountId))
              .where(window)
              .groupBy(payments.collectionAccountId, tenantCollectionAccounts.displayName)
          : q.groupBy === 'router'
            ? await tx
                .select({ key: payments.nasId, label: nasDevices.name, received, count })
                .from(payments)
                .leftJoin(nasDevices, eq(nasDevices.id, payments.nasId))
                .where(window)
                .groupBy(payments.nasId, nasDevices.name)
            : await tx
                .select({ key: sites.id, label: sites.name, received, count })
                .from(payments)
                .leftJoin(nasDevices, eq(nasDevices.id, payments.nasId))
                .leftJoin(sites, eq(sites.id, nasDevices.siteId))
                .where(window)
                .groupBy(sites.id, sites.name);
      const total = rows.reduce((s, r) => s + r.received, 0);
      return {
        groupBy: q.groupBy,
        from: q.from,
        to: q.to,
        total,
        rows: rows
          .map((r) => ({ key: r.key, label: r.label ?? (q.groupBy === 'account' ? 'Other / manual' : 'Not linked to a router'), received: r.received, count: r.count }))
          .sort((a, b) => b.received - a.received),
      };
    });
  }
}
