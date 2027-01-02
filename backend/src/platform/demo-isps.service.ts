import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { conflict, forbidden, notFound } from '../common/errors';
import type { PlatformOwnerPrincipal } from '../common/principal';
import { DatabaseService, type Tx } from '../database/database.service';
import { tenants, type DemoRequest } from '../database/schema';
import { incomeAmount, isIncome } from '../payments/income';

export const REAL_PAYMENT_DAYS = 90;

/** Marks an ISP as NetPort's own demo. Real money in the last 90 days needs two owners. */
@Injectable()
export class DemoIspsService {
  constructor(private readonly db: DatabaseService) {}

  private async lock(tx: Tx, id: string) {
    const [t] = await tx.select().from(tenants).where(eq(tenants.id, id)).for('update');
    if (!t || t.deletedAt) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    return t;
  }

  /** Turning it into a demo would hide a real debt, so bills come first. */
  private async noUnpaidBills(tx: Tx, id: string) {
    const { rows } = await tx.execute(sql`select 1 from platform_invoices where tenant_id = ${id} and status in ('draft', 'open', 'overdue') limit 1`);
    if (rows.length) throw conflict('UNPAID_BILL', 'This ISP has an unpaid or draft bill. Settle or cancel it first.');
  }

  private async realPayments(tx: Tx, id: string): Promise<boolean> {
    const { rows } = await tx.execute(sql`
      select 1 where exists (select 1 from payments p where p.tenant_id = ${id} and ${isIncome()} and ${incomeAmount()} > 0 and coalesce(p.paid_at, p.created_at) > now() - make_interval(days => ${REAL_PAYMENT_DAYS}))
        or exists (select 1 from platform_payments x where x.tenant_id = ${id} and x.status = 'success' and coalesce(x.paid_at, x.created_at) > now() - make_interval(days => ${REAL_PAYMENT_DAYS}))`);
    return rows.length > 0;
  }

  private start(tx: Tx, id: string, r: { reason: string; smsNumbers: string[]; byName: string }) {
    return tx
      .update(tenants)
      .set({ demoSince: new Date(), demoUntil: null, demoReason: r.reason, demoByName: r.byName, demoSmsNumbers: r.smsNumbers, demoRequest: null })
      .where(eq(tenants.id, id));
  }

  /** `marked`, or `waiting` for a second owner. */
  async mark(by: PlatformOwnerPrincipal, id: string, input: { reason: string; smsNumbers: string[] }): Promise<'marked' | 'waiting'> {
    return this.db.asSystem(async (tx) => {
      const t = await this.lock(tx, id);
      if (t.demoSince) throw conflict('ALREADY_DEMO', 'This is already a demo ISP.');
      await this.noUnpaidBills(tx, id);
      const smsNumbers = [...new Set(input.smsNumbers)];
      if (!(await this.realPayments(tx, id))) {
        await this.start(tx, id, { reason: input.reason, smsNumbers, byName: by.name });
        return 'marked';
      }
      const request: DemoRequest = { reason: input.reason, smsNumbers, byId: by.id, byName: by.name, at: new Date().toISOString() };
      await tx.update(tenants).set({ demoRequest: request }).where(eq(tenants.id, id));
      return 'waiting';
    });
  }

  async approve(by: PlatformOwnerPrincipal, id: string) {
    await this.db.asSystem(async (tx) => {
      const r = (await this.lock(tx, id)).demoRequest;
      if (!r) throw conflict('NO_DEMO_REQUEST', 'Nothing is waiting for approval.');
      if (r.byId === by.id) throw forbidden('You asked for this, so another owner must approve it.', 'SECOND_OWNER');
      await this.noUnpaidBills(tx, id);
      await this.start(tx, id, { ...r, byName: `${r.byName}, approved by ${by.name}` });
    });
  }

  async refuse(id: string) {
    await this.db.asSystem(async (tx) => {
      if (!(await this.lock(tx, id)).demoRequest) throw conflict('NO_DEMO_REQUEST', 'Nothing is waiting for approval.');
      await tx.update(tenants).set({ demoRequest: null }).where(eq(tenants.id, id));
    });
  }

  async setNumbers(id: string, smsNumbers: string[]) {
    await this.db.asSystem(async (tx) => {
      if (!(await this.lock(tx, id)).demoSince) throw conflict('NOT_DEMO', 'This is not a demo ISP.');
      await tx.update(tenants).set({ demoSmsNumbers: [...new Set(smsNumbers)] }).where(eq(tenants.id, id));
    });
  }

  /** A normal ISP again, billed from now on only. */
  async end(id: string) {
    await this.db.asSystem(async (tx) => {
      if (!(await this.lock(tx, id)).demoSince) throw conflict('NOT_DEMO', 'This is not a demo ISP.');
      await tx.update(tenants).set({ demoSince: null, demoUntil: new Date(), demoReason: null, demoByName: null, demoSmsNumbers: [] }).where(eq(tenants.id, id));
    });
  }
}
