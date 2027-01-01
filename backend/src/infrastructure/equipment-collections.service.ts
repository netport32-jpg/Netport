import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { conflict, notFound, unprocessable } from '../common/errors';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { realPhone } from '../customers/deleted-phone';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  equipmentCollectionEvents,
  equipmentCollections,
  equipmentItems,
  jobs,
  OPEN_JOB_STATUSES,
  staffUsers,
  type CollectionEventType,
  type CollectionStatus,
  type EquipmentKind,
} from '../database/schema';
import { jobRef, nairobiDayOf } from '../jobs/job-rules';
import { JobsService } from '../jobs/jobs.service';
import { hasLeft, leftReason, leftSince } from './left-customers';

type Line = typeof equipmentCollections.$inferSelect;

const KIND_WORDS: Record<EquipmentKind, string> = { router: 'Router', onu: 'Fibre box (ONU)', cpe: 'Antenna (CPE)', switch: 'Switch', radio: 'Radio', olt: 'OLT', cable: 'Cable', other: 'Equipment' };
const itemWords = (l: Pick<Line, 'kind' | 'model' | 'serial'>) => `${KIND_WORDS[l.kind]} ${l.model}${l.serial ? ` (${l.serial})` : ''}`;
const OUTCOME_WORDS: Partial<Record<CollectionStatus, string>> = { came_back: 'This customer is active again, so there is nothing to collect.', moved: 'This item was already moved somewhere else.' };
const DAY = 86_400_000;
/** Whole days between two Nairobi dates: somebody who left last night has waited one day this morning. */
const daysBetween = (from: Date, to: Date) => Math.max(0, Math.round((Date.parse(nairobiDayOf(to)) - Date.parse(nairobiDayOf(from))) / DAY));

/**
 * Equipment the ISP owns that is still with customers who left. The list is worked out from the
 * customers and the equipment register each time it is used, and kept as lines so that the history
 * (who collected what, or why it was written off) stays. Nobody is ever charged from here.
 */
@Injectable()
export class EquipmentCollectionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly jobsSvc: JobsService,
  ) {}

  private async event(tx: Tx, l: Pick<Line, 'id' | 'tenantId'>, type: CollectionEventType, actorId: string | null, note?: string | null, data?: Record<string, unknown>) {
    await tx.insert(equipmentCollectionEvents).values({ tenantId: l.tenantId, collectionId: l.id, type, actorId, note: note ?? null, data: data ?? null });
  }

  /** Adds lines for customers who left and closes those of customers who came back. One at a time per ISP. */
  async sync(tx: Tx, tenantId: string): Promise<void> {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`equipment-collections:${tenantId}`}))`);
    const closed = await tx.execute<{ id: string; status: CollectionStatus; job_id: string | null }>(sql`
      update equipment_collections l
      set status = case when e.id is not null then 'came_back' else 'moved' end, resolved_at = now(), updated_at = now()
      from equipment_collections x
      left join equipment_items e on e.id = x.equipment_id and e.customer_id = x.customer_id and e.status in ('installed', 'faulty')
      left join customers c on c.id = e.customer_id
      left join subscriptions s on s.customer_id = c.id
      where x.id = l.id and l.tenant_id = ${tenantId} and l.status = 'waiting' and (e.id is null or not ${hasLeft()})
      returning l.id, l.status, l.job_id`);
    for (const r of closed.rows) await this.event(tx, { id: r.id, tenantId }, r.status as CollectionEventType, null);

    // Deleted after lapsing, or restored but still lapsed: the line stays, with today's reason.
    await tx.execute(sql`
      update equipment_collections l set left_reason = ${leftReason()}, updated_at = now()
      from customers c left join subscriptions s on s.customer_id = c.id
      where c.id = l.customer_id and l.tenant_id = ${tenantId} and l.status = 'waiting' and l.left_reason <> ${leftReason()}`);

    const added = await tx.execute<{ id: string }>(sql`
      insert into equipment_collections (tenant_id, equipment_id, customer_id, left_reason, left_at, kind, model, serial)
      select e.tenant_id, e.id, c.id, ${leftReason()}, ${leftSince()}, e.kind, e.model, e.serial
      from equipment_items e
      join customers c on c.id = e.customer_id
      left join subscriptions s on s.customer_id = c.id
      where e.tenant_id = ${tenantId} and e.status in ('installed', 'faulty') and ${hasLeft()}
      on conflict do nothing
      returning id`);
    for (const r of added.rows) await this.event(tx, { id: r.id, tenantId }, 'listed', null);

    // A visit planned only for lines that closed by themselves must not send anybody out.
    for (const jobId of new Set(closed.rows.map((r) => r.job_id).filter((x): x is string => !!x))) {
      const [still] = await tx
        .select({ id: equipmentCollections.id })
        .from(equipmentCollections)
        .where(and(eq(equipmentCollections.jobId, jobId), eq(equipmentCollections.status, 'waiting')))
        .limit(1);
      if (!still) await this.jobsSvc.cancelUnneededIn(tx, jobId, 'Nothing left to collect: the customer is active again or the item was moved.');
    }
  }

  async list(s: StaffPrincipal, q: PageQuery & { show: 'waiting' | 'closed' }) {
    const seesContact = s.isOwner || s.permissions.has('customers.search');
    return this.db.tx(async (tx) => {
      await this.sync(tx, s.tenantId);
      const where = q.show === 'waiting' ? eq(equipmentCollections.status, 'waiting') : ne(equipmentCollections.status, 'waiting');
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(equipmentCollections).where(where);
      const rows = await tx
        .select({ l: equipmentCollections, name: customers.fullName, account: customers.accountNumber, phone: customers.phone, address: customers.address, deletedAt: customers.deletedAt, job: jobs, tech: staffUsers.fullName })
        .from(equipmentCollections)
        .leftJoin(customers, eq(customers.id, equipmentCollections.customerId))
        .leftJoin(jobs, eq(jobs.id, equipmentCollections.jobId))
        .leftJoin(staffUsers, eq(staffUsers.id, jobs.assigneeId))
        .where(where)
        .orderBy(q.show === 'waiting' ? asc(equipmentCollections.leftAt) : desc(equipmentCollections.resolvedAt), asc(equipmentCollections.id))
        .limit(q.limit)
        .offset(offsetOf(q));
      const now = new Date();
      return paged(
        rows.map(({ l, name, account, phone, address, deletedAt, job, tech }) => ({
          id: l.id,
          status: l.status,
          kind: l.kind,
          model: l.model,
          serial: l.serial,
          leftReason: l.leftReason,
          leftAt: l.leftAt.toISOString(),
          daysWaiting: daysBetween(l.leftAt, l.resolvedAt ?? now),
          resolvedAt: l.resolvedAt?.toISOString() ?? null,
          customer: l.customerId
            ? { id: l.customerId, name: name ?? null, accountNumber: account ?? null, deleted: !!deletedAt, phone: seesContact ? realPhone(phone) : null, address: seesContact ? address : null }
            : null,
          job: job
            ? { id: job.id, ref: jobRef(job.number), status: job.status, open: OPEN_JOB_STATUSES.includes(job.status), technician: tech, scheduledStart: job.scheduledStart?.toISOString() ?? null, scheduledEnd: job.scheduledEnd?.toISOString() ?? null }
            : null,
        })),
        total,
        q,
      );
    });
  }

  async history(id: string) {
    return this.db.tx(async (tx) => {
      const [l] = await tx.select({ id: equipmentCollections.id }).from(equipmentCollections).where(eq(equipmentCollections.id, id));
      if (!l) throw notFound('Item to collect', 'COLLECTION_NOT_FOUND');
      const rows = await tx
        .select({ e: equipmentCollectionEvents, actor: staffUsers.fullName })
        .from(equipmentCollectionEvents)
        .leftJoin(staffUsers, eq(staffUsers.id, equipmentCollectionEvents.actorId))
        .where(eq(equipmentCollectionEvents.collectionId, id))
        .orderBy(asc(equipmentCollectionEvents.createdAt));
      return rows.map(({ e, actor }) => ({ id: e.id, type: e.type, by: e.actorId ? (actor ?? 'Former staff') : 'NetPort', note: e.note, data: e.data, at: e.createdAt.toISOString() }));
    });
  }

  /** The line after a fresh look at the customer, locked; refuses when there is nothing to collect any more. */
  private async open(tx: Tx, tenantId: string, id: string): Promise<Line> {
    await this.sync(tx, tenantId);
    const [l] = await tx.select().from(equipmentCollections).where(eq(equipmentCollections.id, id)).for('update');
    if (!l) throw notFound('Item to collect', 'COLLECTION_NOT_FOUND');
    return l;
  }

  /** One visit for everything this customer still has. */
  async book(s: StaffPrincipal, id: string, b: { assigneeId?: string | null; scheduledStart?: Date | null; scheduledEnd?: Date | null; note?: string | null }) {
    const job = await this.db.tx(async (tx) => {
      const l = await this.open(tx, s.tenantId, id);
      if (l.status !== 'waiting' || !l.customerId) throw conflict('COLLECTION_CLOSED', OUTCOME_WORDS[l.status] ?? 'This item is no longer waiting');
      const lines = await tx
        .select({ l: equipmentCollections, job: jobs.status })
        .from(equipmentCollections)
        .leftJoin(jobs, eq(jobs.id, equipmentCollections.jobId))
        .where(and(eq(equipmentCollections.customerId, l.customerId), eq(equipmentCollections.status, 'waiting')));
      const free = lines.filter((x) => !x.job || !OPEN_JOB_STATUSES.includes(x.job)).map((x) => x.l);
      if (!free.some((x) => x.id === id)) throw conflict('COLLECTION_BOOKED', 'A visit is already booked for this item');
      const items = free.map(itemWords);
      const made = await this.jobsSvc.createIn(tx, s, {
        type: 'collection',
        title: (items.length === 1 ? `Collect ${items[0]}` : `Collect ${items.length} items`).slice(0, 140),
        description: [`To collect: ${items.join('; ')}.`, b.note?.trim()].filter(Boolean).join('\n'),
        customerId: l.customerId,
        assigneeId: b.assigneeId ?? null,
        scheduledStart: b.scheduledStart ?? null,
        scheduledEnd: b.scheduledEnd ?? null,
        checklist: [...items.slice(0, 25).map((i) => `Collected: ${i}`.slice(0, 120)), 'Power adapter and cables collected', 'Condition noted'],
      });
      await tx.update(equipmentCollections).set({ jobId: made.id }).where(inArray(equipmentCollections.id, free.map((x) => x.id)));
      for (const x of free) await this.event(tx, x, 'job_booked', s.id, null, { jobId: made.id, job: jobRef(made.number) });
      return made;
    });
    await this.jobsSvc.announce(job);
    return { jobId: job.id, ref: jobRef(job.number) };
  }

  /** How it ended. The equipment register follows in the same step; the customer's bill is not touched. */
  async close(s: StaffPrincipal, id: string, b: { outcome: 'collected' | 'lost' | 'written_off'; condition?: 'good' | 'faulty'; note?: string | null }) {
    const note = b.note?.trim() || null;
    if (b.outcome !== 'collected' && (note?.length ?? 0) < 3) throw unprocessable('COLLECTION_REASON', 'Write the reason');
    return this.db.tx(async (tx) => {
      const l = await this.open(tx, s.tenantId, id);
      if (l.status === b.outcome) return { id, status: l.status };
      if (l.status !== 'waiting') throw conflict('COLLECTION_CLOSED', OUTCOME_WORDS[l.status] ?? 'This item was already dealt with');
      const status = b.outcome === 'collected' ? (b.condition === 'faulty' ? 'faulty' : 'in_stock') : 'retired';
      if (l.equipmentId) await tx.update(equipmentItems).set({ status, customerId: null, siteId: null, staffId: null }).where(eq(equipmentItems.id, l.equipmentId));
      await tx.update(equipmentCollections).set({ status: b.outcome, resolvedAt: new Date() }).where(eq(equipmentCollections.id, id));
      await this.event(tx, l, b.outcome, s.id, note, { equipmentStatus: status });
      return { id, status: b.outcome };
    });
  }
}
