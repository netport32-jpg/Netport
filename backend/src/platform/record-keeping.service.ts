import { Injectable, Logger } from '@nestjs/common';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { badRequest, conflict, notFound } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { customers, legalHolds, policyNotices, tenants, type PolicyDocument } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';

export interface HoldDto {
  id: string;
  tenantId: string;
  tenantName: string;
  /** Null = the whole ISP. NetPort is not shown which customer an ISP's own hold is about. */
  customerId: string | null;
  reason: string;
  placedBy: string;
  placedAt: string;
}

const DOCUMENT: Record<PolicyDocument, { name: string; noticeDays: number }> = {
  // The Terms promise 30 days' notice, the Privacy notice 14.
  terms: { name: 'Terms of service', noticeDays: 30 },
  privacy: { name: 'Privacy notice', noticeDays: 14 },
  refunds: { name: 'Refund and cancellation policy', noticeDays: 30 },
  processing: { name: 'Data processing agreement', noticeDays: 30 },
};
const DAY = 86_400_000;
const isUnique = (e: unknown) => ((e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code) === '23505';

/** Legal holds, and telling ISP owners about new NetPort policies before they apply. */
@Injectable()
export class RecordKeepingService {
  private readonly logger = new Logger(RecordKeepingService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
  ) {}

  // ----------------------------------------------------------------- holds

  async customerHold(tenantId: string, customerId: string): Promise<Omit<HoldDto, 'tenantName'> | null> {
    const [h] = await this.db.withTenant(tenantId, (tx) => tx.select().from(legalHolds).where(and(eq(legalHolds.tenantId, tenantId), eq(legalHolds.customerId, customerId), isNull(legalHolds.releasedAt))));
    return h ? { id: h.id, tenantId: h.tenantId, customerId: h.customerId, reason: h.reason, placedBy: h.placedByName, placedAt: h.createdAt.toISOString() } : null;
  }

  async holdCustomer(tenantId: string, customerId: string, reason: string, by: { name: string }) {
    await this.db.withTenant(tenantId, async (tx) => {
      const [c] = await tx.select({ erasedAt: customers.erasedAt }).from(customers).where(and(eq(customers.id, customerId), eq(customers.tenantId, tenantId))).for('update');
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      if (c.erasedAt) throw conflict('ALREADY_ERASED', 'This customer’s details were already erased');
      await tx.insert(legalHolds).values({ tenantId, customerId, reason, placedByName: by.name }).onConflictDoNothing();
    });
    return this.customerHold(tenantId, customerId);
  }

  async releaseCustomer(tenantId: string, customerId: string, note: string, by: { name: string }): Promise<null> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .update(legalHolds)
        .set({ releasedAt: new Date(), releasedByName: by.name, releaseNote: note })
        .where(and(eq(legalHolds.tenantId, tenantId), eq(legalHolds.customerId, customerId), isNull(legalHolds.releasedAt)))
        .returning({ id: legalHolds.id }),
    );
    if (!rows.length) throw conflict('NOT_HELD', 'There is no legal hold on this customer');
    return null;
  }

  /** Open holds: NetPort's on whole ISPs, and how many each ISP has on its own customers. */
  async holds(): Promise<{ isps: HoldDto[]; customerHolds: { tenantId: string; tenantName: string; customers: number }[] }> {
    return this.db.asSystem(async (tx) => {
      const isps = await tx
        .select({ h: legalHolds, name: tenants.name })
        .from(legalHolds)
        .innerJoin(tenants, eq(tenants.id, legalHolds.tenantId))
        .where(and(isNull(legalHolds.releasedAt), isNull(legalHolds.customerId)))
        .orderBy(desc(legalHolds.createdAt));
      const own = await tx
        .select({ tenantId: legalHolds.tenantId, tenantName: tenants.name, customers: count() })
        .from(legalHolds)
        .innerJoin(tenants, eq(tenants.id, legalHolds.tenantId))
        .where(and(isNull(legalHolds.releasedAt), sql`${legalHolds.customerId} is not null`))
        .groupBy(legalHolds.tenantId, tenants.name);
      return {
        isps: isps.map(({ h, name }) => ({ id: h.id, tenantId: h.tenantId, tenantName: name, customerId: null, reason: h.reason, placedBy: h.placedByName, placedAt: h.createdAt.toISOString() })),
        customerHolds: own,
      };
    });
  }

  async holdIsp(tenantId: string, reason: string, by: { name: string }) {
    await this.db.asSystem(async (tx) => {
      // The same row the erase job locks: a hold is either in time, or told that it is too late.
      const [t] = await tx.select({ erasedAt: tenants.erasedAt }).from(tenants).where(eq(tenants.id, tenantId)).for('update');
      if (!t || t.erasedAt) throw notFound('ISP', 'TENANT_NOT_FOUND');
      await tx.insert(legalHolds).values({ tenantId, reason, placedByName: by.name }).onConflictDoNothing();
    });
    return this.holds();
  }

  async releaseIsp(holdId: string, note: string, by: { name: string }) {
    const rows = await this.db.asSystem((tx) =>
      tx
        .update(legalHolds)
        .set({ releasedAt: new Date(), releasedByName: by.name, releaseNote: note })
        .where(and(eq(legalHolds.id, holdId), isNull(legalHolds.customerId), isNull(legalHolds.releasedAt)))
        .returning({ id: legalHolds.id }),
    );
    if (!rows.length) throw conflict('NOT_HELD', 'This hold was already ended');
    return this.holds();
  }

  // ----------------------------------------------------------------- notices about NetPort's policies

  /** Everyone who still has an agreement with NetPort, also while a bill is unpaid. */
  private owners() {
    return this.db.asSystem((tx) => tx.select({ id: tenants.id, name: tenants.name, ownerName: tenants.ownerName, ownerEmail: tenants.ownerEmail }).from(tenants).where(and(isNull(tenants.deletedAt), isNull(tenants.erasedAt), isNull(tenants.closedAt))));
  }

  async notices() {
    const rows = await this.db.asSystem((tx) => tx.select().from(policyNotices).orderBy(desc(policyNotices.createdAt)).limit(50));
    return {
      isps: (await this.owners()).length,
      noticeDays: Object.fromEntries(Object.entries(DOCUMENT).map(([k, d]) => [k, d.noticeDays])) as Record<PolicyDocument, number>,
      sent: rows.map((r) => ({ id: r.id, document: r.document, appliesOn: r.appliesOn, summary: r.summary, sentTo: r.sentTo, sentBy: r.sentByName, sentAt: r.createdAt.toISOString() })),
    };
  }

  async notify(b: { document: PolicyDocument; appliesOn: string; summary: string }, by: { name: string }, now = new Date()) {
    const doc = DOCUMENT[b.document];
    const today = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(now)}T00:00:00Z`);
    const day = new Date(`${b.appliesOn}T00:00:00Z`);
    if (day.getTime() - today.getTime() < doc.noticeDays * DAY) throw badRequest('NOTICE_TOO_SHORT', `The ${doc.name} needs at least ${doc.noticeDays} days' notice. Choose a later date.`);
    let id: string;
    try {
      [{ id }] = await this.db.asSystem((tx) => tx.insert(policyNotices).values({ document: b.document, appliesOn: b.appliesOn, summary: b.summary, sentByName: by.name }).returning({ id: policyNotices.id }));
    } catch (e) {
      if (isUnique(e)) throw conflict('NOTICE_ALREADY_SENT', 'ISPs were already told about this document for that date');
      throw e;
    }
    const date = day.toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
    let sentTo = 0;
    const failed: string[] = [];
    for (const t of await this.owners()) {
      const text = [
        `Hello ${t.ownerName},`,
        `NetPort's ${doc.name} changes on ${date}.`,
        `What changes:\n${b.summary}`,
        `Until ${date} the present wording applies. If you do not agree, you can close your account before that day: ${env.PUBLIC_APP_URL}/admin/billing`,
        'Questions? Answer this email.',
      ].join('\n\n');
      try {
        await this.messaging.queueEmail({ to: t.ownerEmail, subject: `NetPort's ${doc.name} changes on ${date}`, text }, `policy-notice:${id}:${t.id}`);
        sentTo++;
      } catch (err) {
        failed.push(t.name);
        this.logger.warn({ err: (err as Error).message, tenantId: t.id }, 'Policy notice could not be queued');
      }
    }
    await this.db.asSystem((tx) => tx.update(policyNotices).set({ sentTo }).where(eq(policyNotices.id, id)));
    return { ...(await this.notices()), failed };
  }
}
