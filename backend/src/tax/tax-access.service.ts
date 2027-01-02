import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { taxSellers, taxStage } from '../database/schema';
import { taxOpen } from './tax-open';
import type { Seller } from './tax-planner.service';
import { STAGE_ORDER } from './tax-rules';

@Injectable()
export class TaxAccess {
  constructor(private readonly db: DatabaseService) {}

  async stage() {
    const [g] = await this.db.asSystem((tx) => tx.select().from(taxStage).where(eq(taxStage.id, 'main')));
    return g;
  }

  isOpen(tenantId: string): Promise<boolean> {
    return this.db.withTenant(tenantId, (tx) => taxOpen(tx, tenantId));
  }

  /** Hidden means hidden: the same answer as for an address that does not exist. */
  async assertOpen(tenantId: string): Promise<void> {
    if (!(await this.isOpen(tenantId))) throw notFound('Page');
  }

  /** Sellers the background work is for. */
  async openSellers(): Promise<Seller[]> {
    const g = await this.stage();
    const all = await this.db.asSystem((tx) =>
      tx
        .select({ s: taxSellers, open: sql<boolean>`case when ${taxSellers.tenantId} is null then true else tax_open(${taxSellers.tenantId}) end` })
        .from(taxSellers)
        .where(sql`${taxSellers.kind} <> 'practice' and (${taxSellers.mode} <> 'off' or exists (select 1 from tax_documents d where d.seller_id = ${taxSellers.id} and d.status in ('waiting', 'sent')))`),
    );
    return all.filter((r) => r.open && (r.s.kind === 'isp' || STAGE_ORDER[g.stage] >= STAGE_ORDER.netport || r.s.firstLiveAt)).map((r) => r.s);
  }
}
