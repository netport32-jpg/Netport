import { EntitlementsService } from '../entitlements/entitlements.service';
import { Injectable } from '@nestjs/common';
import { asc, count, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { nasDevices, sites, type SiteKind } from '../database/schema';
import { conflict, notFound } from '../common/errors';

export interface SiteInput {
  name: string;
  kind: SiteKind;
  county?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  notes?: string | null;
}

export type SiteRow = typeof sites.$inferSelect;

export const toSiteDto = (s: SiteRow, routerCount = 0) => ({
  id: s.id,
  name: s.name,
  kind: s.kind,
  county: s.county,
  latitude: s.latitude,
  longitude: s.longitude,
  notes: s.notes,
  collectionAccountId: s.collectionAccountId,
  routerCount,
  createdAt: s.createdAt.toISOString(),
});

/** Physical places the ISP serves from; routers and (later) monitored nodes hang off them. */
@Injectable()
export class SitesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
  ) {}

  list() {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({ s: sites, routers: count(nasDevices.id) })
        .from(sites)
        .leftJoin(nasDevices, eq(nasDevices.siteId, sites.id))
        .groupBy(sites.id)
        .orderBy(asc(sites.name));
      return rows.map((r) => toSiteDto(r.s, Number(r.routers)));
    });
  }

  async create(tenantId: string, input: SiteInput) {
    const [row] = await this.db.tx(async (tx) => {
      await this.entitlements.assertCanAdd(tx, tenantId, 'sites');
      return tx.insert(sites).values({ tenantId, ...input }).returning();
    });
    return toSiteDto(row);
  }

  async update(id: string, input: Partial<SiteInput>) {
    const [row] = await this.db.tx((tx) => tx.update(sites).set(input).where(eq(sites.id, id)).returning());
    if (!row) throw notFound('Site', 'SITE_NOT_FOUND');
    return toSiteDto(row);
  }

  async remove(id: string) {
    return this.db.tx(async (tx) => {
      const [{ n }] = await tx.select({ n: count() }).from(nasDevices).where(eq(nasDevices.siteId, id));
      if (n > 0) throw conflict('SITE_IN_USE', 'Move or remove the routers at this site first.');
      const [row] = await tx.delete(sites).where(eq(sites.id, id)).returning({ id: sites.id });
      if (!row) throw notFound('Site', 'SITE_NOT_FOUND');
      return { success: true as const };
    });
  }
}
