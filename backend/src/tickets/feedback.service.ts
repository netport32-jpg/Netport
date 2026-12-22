import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, gt, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, feedbackRequests, feedbackResponses, jobs, notifications, staffUsers, tickets } from '../database/schema';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { listOf, offsetOf, paged, type PageQuery } from '../common/pagination';
import { chunk, segmentRecipients, type CustomerSegment } from '../marketing/segments';
import { toFeedbackRequestDto, toFeedbackResponseDto, type FeedbackRequestRow } from './ticket.dto';

export interface StaffCard {
  code: string;
  /** "Peter K." */
  name: string;
  department: string | null;
  staffNumber: number;
}

/** What a customer may see of a team member: first name and last initial, never the full name or contact. */
export function staffCard(r: { fullName: string; department: string | null; staffNumber: number; code: string }): StaffCard {
  const parts = r.fullName.trim().split(/\s+/);
  const name = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
  return { code: r.code, name, department: r.department, staffNumber: r.staffNumber };
}

export const FEEDBACK_SUBJECTS = ['ticket', 'job', 'staff', 'service', 'app', 'billing'] as const;
export const FEEDBACK_CATEGORIES = ['internet_quality', 'speed', 'billing', 'app', 'support'] as const;
type SubjectType = (typeof FEEDBACK_SUBJECTS)[number];
type Category = (typeof FEEDBACK_CATEGORIES)[number];

const DAY = 86_400_000;
const DEFAULT_TTL_DAYS = 14;
const SEGMENT_CAP = 5000;
const REMINDER_INTERVAL_MS = 48 * 3_600_000;
const MAX_REMINDERS = 3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CreateRequestInput {
  customerId?: string;
  segment?: CustomerSegment;
  subjectType: SubjectType;
  subjectId?: string;
  prompt: string;
  expiresAt?: string;
  trigger: 'manual' | 'periodic_nps';
}

export interface SubmitFeedbackInput {
  requestId?: string;
  /** The review code a staff member gave the customer (rates that person directly). */
  staffCode?: string;
  subjectType: SubjectType;
  subjectId?: string;
  rating?: number;
  npsScore?: number;
  category?: Category;
  comment?: string;
}

const pct = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 100));
const npsOf = (promoters: number, detractors: number, total: number) => (total === 0 ? 0 : Math.round(((promoters - detractors) / total) * 100));

@Injectable()
export class FeedbackService {
  constructor(private readonly db: DatabaseService) {}

  listRequests(q: PageQuery & { status?: 'pending' | 'submitted' | 'expired'; subjectType?: SubjectType; customerId?: string }) {
    const conds: (SQL | undefined)[] = [
      q.subjectType ? eq(feedbackRequests.subjectType, q.subjectType) : undefined,
      q.customerId ? eq(feedbackRequests.customerId, q.customerId) : undefined,
    ];
    if (q.status === 'pending') conds.push(eq(feedbackRequests.status, 'pending'), gt(feedbackRequests.expiresAt, sql`now()`));
    if (q.status === 'submitted') conds.push(eq(feedbackRequests.status, 'submitted'));
    if (q.status === 'expired') {
      conds.push(or(eq(feedbackRequests.status, 'expired'), and(eq(feedbackRequests.status, 'pending'), lt(feedbackRequests.expiresAt, sql`now()`))));
    }
    const where = and(...conds);
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(feedbackRequests).where(where);
      const rows = await tx
        .select({ r: feedbackRequests, customerName: customers.fullName })
        .from(feedbackRequests)
        .innerJoin(customers, eq(customers.id, feedbackRequests.customerId))
        .where(where)
        .orderBy(desc(feedbackRequests.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => toFeedbackRequestDto(r.r, r.customerName)),
        total,
        q,
      );
    });
  }

  /** One request for a customer, or one per customer in a segment (skipping customers with the same pending ask). */
  async createRequests(s: StaffPrincipal, input: CreateRequestInput) {
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : new Date(Date.now() + DEFAULT_TTL_DAYS * DAY);
    if (expiresAt.getTime() <= Date.now() || expiresAt.getTime() > Date.now() + 90 * DAY) {
      throw badRequest('EXPIRY_INVALID', 'Expiry must be within the next 90 days');
    }
    const subjectId = input.subjectId ?? null;
    return this.db.tx(async (tx) => {
      const pendingSame = and(
        eq(feedbackRequests.status, 'pending'),
        gt(feedbackRequests.expiresAt, sql`now()`),
        eq(feedbackRequests.subjectType, input.subjectType),
        subjectId ? eq(feedbackRequests.subjectId, subjectId) : isNull(feedbackRequests.subjectId),
      );
      const base = {
        tenantId: s.tenantId,
        trigger: input.trigger,
        subjectType: input.subjectType,
        subjectId,
        prompt: input.prompt,
        expiresAt,
      };

      if (input.customerId) {
        const [c] = await tx
          .select({ id: customers.id, name: customers.fullName })
          .from(customers)
          .where(and(eq(customers.id, input.customerId), isNull(customers.deletedAt)));
        if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
        const [dup] = await tx
          .select({ id: feedbackRequests.id })
          .from(feedbackRequests)
          .where(and(pendingSame, eq(feedbackRequests.customerId, c.id)))
          .limit(1);
        if (dup) throw conflict('FEEDBACK_REQUEST_EXISTS', 'A pending feedback request already exists for this customer and subject');
        const [row] = await tx
          .insert(feedbackRequests)
          .values({ ...base, customerId: c.id, recipientMode: 'individual' })
          .returning();
        await this.notifyRequested(tx, [row]);
        return { count: 1, skipped: 0, request: toFeedbackRequestDto(row, c.name) };
      }

      const segment = input.segment!;
      const recipients = await segmentRecipients(tx, segment, SEGMENT_CAP);
      const already = new Set(
        (await tx.select({ id: feedbackRequests.customerId }).from(feedbackRequests).where(pendingSame)).map((r) => r.id),
      );
      const targets = recipients.filter((r) => !already.has(r.id));
      let created = 0;
      for (const part of chunk(targets, 1000)) {
        const rows = await tx
          .insert(feedbackRequests)
          .values(part.map((c) => ({ ...base, customerId: c.id, recipientMode: 'segment' as const, segment })))
          .returning();
        await this.notifyRequested(tx, rows);
        created += rows.length;
      }
      return { count: created, skipped: recipients.length - created, request: null };
    });
  }

  /** Nudges pending, unexpired requests older than 48h (at most once per 48h, 3 times in total). */
  async sendReminders() {
    return this.db.tx(async (tx) => {
      const cutoff = new Date(Date.now() - REMINDER_INTERVAL_MS);
      const rows = await tx
        .update(feedbackRequests)
        .set({ lastReminderAt: new Date(), reminderCount: sql`${feedbackRequests.reminderCount} + 1` })
        .where(
          and(
            eq(feedbackRequests.status, 'pending'),
            gt(feedbackRequests.expiresAt, sql`now()`),
            lt(feedbackRequests.createdAt, cutoff),
            or(isNull(feedbackRequests.lastReminderAt), lt(feedbackRequests.lastReminderAt, cutoff)),
            lt(feedbackRequests.reminderCount, MAX_REMINDERS),
          ),
        )
        .returning();
      for (const part of chunk(rows, 1000)) {
        await tx
          .insert(notifications)
          .values(
            part.map((r) => ({
              tenantId: r.tenantId,
              customerId: r.customerId,
              type: 'system' as const,
              title: 'We would love your feedback',
              body: r.prompt,
              href: '/app',
              dedupeKey: `fbrem:${r.id}:${r.reminderCount}`,
            })),
          )
          .onConflictDoNothing();
      }
      return { count: rows.length };
    });
  }

  async pendingFor(customerId: string) {
    const rows = await this.db.tx((tx) =>
      tx
        .select()
        .from(feedbackRequests)
        .where(and(eq(feedbackRequests.customerId, customerId), eq(feedbackRequests.status, 'pending'), gt(feedbackRequests.expiresAt, sql`now()`)))
        .orderBy(desc(feedbackRequests.createdAt))
        .limit(50),
    );
    return listOf(rows.map((r) => toFeedbackRequestDto(r, null)));
  }

  /** First name and role of the person behind a review code (or staff number), so the customer knows who they're rating. */
  async staffByCode(code: string) {
    const c = code.trim().toUpperCase();
    if (!/^[0-9A-Z]{4,8}$/.test(c)) throw notFound('Staff member', 'STAFF_CODE_NOT_FOUND');
    return this.db.tx(async (tx) => {
      const [st] = await tx
        .select({ id: staffUsers.id, fullName: staffUsers.fullName, department: staffUsers.department })
        .from(staffUsers)
        .where(and(eq(staffUsers.reviewCode, c), eq(staffUsers.status, 'active')))
        .limit(1);
      if (!st) throw notFound('Staff member', 'STAFF_CODE_NOT_FOUND');
      return { code: c, name: st.fullName.trim().split(/\s+/)[0], department: st.department };
    });
  }

  /**
   * "Who helped you?": active team members matching a name, staff number or review code. Customers
   * see first name, last initial, department and number, enough to tell two Peters apart.
   */
  async searchStaff(q: string) {
    const term = q.trim();
    if (term.length < 2) return { data: [] as StaffCard[] };
    const digits = /^(no\.?\s*|#)?\d{1,6}$/i.test(term) ? Number(term.replace(/\D/g, '')) : null;
    const code = /^[0-9A-Z]{4,8}$/i.test(term) ? term.toUpperCase() : null;
    const like = `%${term.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({ fullName: staffUsers.fullName, department: staffUsers.department, staffNumber: staffUsers.staffNumber, code: staffUsers.reviewCode })
        .from(staffUsers)
        .where(
          and(
            eq(staffUsers.status, 'active'),
            or(
              sql`${staffUsers.fullName} ilike ${like}`,
              digits !== null ? eq(staffUsers.staffNumber, digits) : undefined,
              code ? eq(staffUsers.reviewCode, code) : undefined,
            ),
          ),
        )
        .orderBy(staffUsers.fullName)
        .limit(8);
      return { data: rows.map(staffCard) };
    });
  }

  /** People who installed, repaired or answered for this customer in the last 120 days: rate them in one tap. */
  async servedRecently(customerId: string) {
    return this.db.tx(async (tx) => {
      const rows = (
        await tx.execute(sql`
          select su.full_name, su.department, su.staff_number, su.review_code as code, w.what, w.at
          from (
            select j.assignee_id as staff_id, j.type as what, j.completed_at as at from jobs j
            where j.customer_id = ${customerId} and j.status = 'done' and j.assignee_id is not null and j.completed_at > now() - interval '120 days'
            union all
            select t.assigned_to_id, 'ticket', t.resolved_at from tickets t
            where t.customer_id = ${customerId} and t.assigned_to_id is not null and t.resolved_at > now() - interval '120 days'
          ) w
          join staff_users su on su.id = w.staff_id and su.status = 'active'
          order by w.at desc
          limit 20
        `)
      ).rows as { full_name: string; department: string | null; staff_number: number; code: string; what: string; at: Date }[];
      const seen = new Set<string>();
      const out: (StaffCard & { what: string; at: string })[] = [];
      for (const r of rows) {
        if (seen.has(r.code)) continue;
        seen.add(r.code);
        out.push({
          ...staffCard({ fullName: r.full_name, department: r.department, staffNumber: Number(r.staff_number), code: r.code }),
          what: r.what,
          at: new Date(r.at).toISOString(),
        });
      }
      return { data: out.slice(0, 5) };
    });
  }

  /** Who served the customer, for team performance. */
  private async servedBy(tx: Tx, subjectType: SubjectType, subjectId: string | null): Promise<string | null> {
    if (!subjectId || !UUID_RE.test(subjectId)) return null;
    if (subjectType === 'staff') return subjectId;
    if (subjectType === 'ticket') {
      const [t] = await tx.select({ id: tickets.assignedToId }).from(tickets).where(eq(tickets.id, subjectId));
      return t?.id ?? null;
    }
    if (subjectType === 'job') {
      const [j] = await tx.select({ id: jobs.assigneeId }).from(jobs).where(eq(jobs.id, subjectId));
      return j?.id ?? null;
    }
    return null;
  }

  /**
   * Whether a rating of `staffId` by this customer is backed by real service: the request came
   * from us after a visit or ticket, or that person completed a job or handled a ticket for this
   * customer in the last 30 days. A code alone (a friend, a stranger) is kept but not counted.
   */
  private async integrity(tx: Tx, customerId: string, staffId: string, fromRequest: boolean) {
    const [r] = (
      await tx.execute(sql`
        select
          exists (select 1 from jobs where assignee_id = ${staffId} and customer_id = ${customerId} and status = 'done' and completed_at > now() - interval '30 days') as served_job,
          exists (select 1 from tickets where assigned_to_id = ${staffId} and customer_id = ${customerId} and updated_at > now() - interval '30 days') as served_ticket,
          exists (select 1 from jobs where assignee_id = ${staffId} and customer_id = ${customerId} and status = 'done' and completed_at > now() - interval '15 minutes') as on_spot
      `)
    ).rows as { served_job: boolean; served_ticket: boolean; on_spot: boolean }[];
    return { verified: fromRequest || !!r?.served_job || !!r?.served_ticket, onSpot: !!r?.on_spot };
  }

  async submit(s: SubscriberPrincipal, input: SubmitFeedbackInput) {
    return this.db.tx(async (tx) => {
      let subjectType = input.subjectType;
      let subjectId = input.subjectId ?? null;
      if (input.staffCode) {
        const code = input.staffCode.trim().toUpperCase();
        const [st] = /^[0-9A-Z]{4,8}$/.test(code)
          ? await tx.select({ id: staffUsers.id }).from(staffUsers).where(and(eq(staffUsers.reviewCode, code), eq(staffUsers.status, 'active')))
          : [];
        if (!st) throw notFound('Staff member', 'STAFF_CODE_NOT_FOUND');
        const [recent] = await tx
          .select({ id: feedbackResponses.id })
          .from(feedbackResponses)
          .where(and(eq(feedbackResponses.customerId, s.id), eq(feedbackResponses.staffId, st.id), gt(feedbackResponses.submittedAt, sql`now() - interval '7 days'`)))
          .limit(1);
        if (recent) throw conflict('ALREADY_RATED', 'You rated this person recently. Thank you!');
        subjectType = 'staff';
        subjectId = st.id;
      }
      if (input.requestId) {
        const [req] = await tx
          .select()
          .from(feedbackRequests)
          .where(and(eq(feedbackRequests.id, input.requestId), eq(feedbackRequests.customerId, s.id)))
          .for('update');
        if (!req) throw notFound('Feedback request', 'FEEDBACK_REQUEST_NOT_FOUND');
        if (req.status === 'submitted') throw conflict('FEEDBACK_ALREADY_SUBMITTED', 'You have already responded to this request');
        if (req.status !== 'pending' || req.expiresAt < new Date()) {
          throw unprocessable('FEEDBACK_REQUEST_EXPIRED', 'This feedback request has expired');
        }
        subjectType = req.subjectType;
        subjectId = req.subjectId;
        await tx.update(feedbackRequests).set({ status: 'submitted' }).where(eq(feedbackRequests.id, req.id));
      } else if (input.staffCode) {
        // resolved above
      } else if (subjectType === 'ticket' || subjectType === 'staff') {
        if (!subjectId || !UUID_RE.test(subjectId)) throw badRequest('SUBJECT_REQUIRED', `Specify which ${subjectType} this feedback is about`);
        const [found] =
          subjectType === 'ticket'
            ? await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.id, subjectId), eq(tickets.customerId, s.id)))
            : await tx.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.id, subjectId));
        if (!found) throw notFound(subjectType === 'ticket' ? 'Ticket' : 'Staff member');
      }
      const staffId = await this.servedBy(tx, subjectType, subjectId);
      const integrity = staffId ? await this.integrity(tx, s.id, staffId, !!input.requestId) : { verified: true, onSpot: false };
      // One vote per customer per person: a new rating replaces the earlier ones.
      if (staffId) {
        await tx
          .update(feedbackResponses)
          .set({ counted: false })
          .where(and(eq(feedbackResponses.customerId, s.id), eq(feedbackResponses.staffId, staffId), eq(feedbackResponses.counted, true)));
      }
      const [row] = await tx
        .insert(feedbackResponses)
        .values({
          tenantId: s.tenantId,
          requestId: input.requestId ?? null,
          customerId: s.id,
          subjectType,
          subjectId,
          staffId,
          verified: integrity.verified,
          counted: integrity.verified,
          onSpot: integrity.onSpot,
          rating: input.rating ?? null,
          npsScore: input.npsScore ?? null,
          category: input.category ?? null,
          comment: input.comment || null,
        })
        .returning();
      return toFeedbackResponseDto(row, s.name);
    });
  }

  listResponses(q: PageQuery & { subjectType?: SubjectType; category?: Category; customerId?: string }) {
    const where = and(
      q.subjectType ? eq(feedbackResponses.subjectType, q.subjectType) : undefined,
      q.category ? eq(feedbackResponses.category, q.category) : undefined,
      q.customerId ? eq(feedbackResponses.customerId, q.customerId) : undefined,
    );
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(feedbackResponses).where(where);
      const rows = await tx
        .select({ r: feedbackResponses, customerName: customers.fullName })
        .from(feedbackResponses)
        .innerJoin(customers, eq(customers.id, feedbackResponses.customerId))
        .where(where)
        .orderBy(desc(feedbackResponses.submittedAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => toFeedbackResponseDto(r.r, r.customerName)),
        total,
        q,
      );
    });
  }

  async kpis() {
    const r = feedbackResponses;
    return this.db.tx(async (tx) => {
      const [k] = await tx
        .select({
          totalResponses: sql<number>`count(*)::int`,
          avgRating: sql<number | null>`round(avg(${r.rating})::numeric, 1)::float8`,
          ratingCount: sql<number>`count(${r.rating})::int`,
          satisfied: sql<number>`count(*) filter (where ${r.rating} >= 4)::int`,
          npsCount: sql<number>`count(${r.npsScore})::int`,
          promoters: sql<number>`count(*) filter (where ${r.npsScore} >= 9)::int`,
          detractors: sql<number>`count(*) filter (where ${r.npsScore} <= 6)::int`,
          ticketRatings: sql<number>`count(*) filter (where ${r.subjectType} = 'ticket' and ${r.rating} is not null)::int`,
          ticketSatisfied: sql<number>`count(*) filter (where ${r.subjectType} = 'ticket' and ${r.rating} >= 4)::int`,
        })
        .from(r);
      const [req] = await tx
        .select({
          total: sql<number>`count(*)::int`,
          submitted: sql<number>`count(*) filter (where ${feedbackRequests.status} = 'submitted')::int`,
        })
        .from(feedbackRequests)
        .where(gte(feedbackRequests.createdAt, sql`now() - interval '90 days'`));
      const cats = await tx
        .select({
          category: r.category,
          count: sql<number>`count(*)::int`,
          avg: sql<number | null>`round(avg(${r.rating})::numeric, 1)::float8`,
        })
        .from(r)
        .where(inArray(r.category, [...FEEDBACK_CATEGORIES]))
        .groupBy(r.category);
      const trend = await tx.execute<{ w: number; avg: number | null; promoters: number; detractors: number; nps_count: number }>(sql`
        select w.i as w,
          round(avg(${r.rating})::numeric, 1)::float8 as avg,
          count(*) filter (where ${r.npsScore} >= 9)::int as promoters,
          count(*) filter (where ${r.npsScore} <= 6)::int as detractors,
          count(${r.npsScore})::int as nps_count
        from generate_series(0, 7) as w(i)
        left join ${r} on ${r.submittedAt} >= now() - (w.i + 1) * interval '7 days' and ${r.submittedAt} < now() - w.i * interval '7 days'
        group by w.i
        order by w.i desc`);
      return {
        totalResponses: k.totalResponses,
        avgRating: k.avgRating ?? 0,
        npsScore: npsOf(k.promoters, k.detractors, k.npsCount),
        csatRate: pct(k.satisfied, k.ratingCount),
        ticketSatisfactionRate: pct(k.ticketSatisfied, k.ticketRatings),
        responseRate: pct(req.submitted, req.total),
        byCategory: FEEDBACK_CATEGORIES.map((category) => {
          const c = cats.find((x) => x.category === category);
          return { category, avg: c?.avg ?? 0, count: c?.count ?? 0 };
        }),
        trend: trend.rows.map((t) => ({ week: `W-${t.w}`, avg: t.avg ?? 0, nps: npsOf(t.promoters, t.detractors, t.nps_count) })),
      };
    });
  }

  private async notifyRequested(tx: Tx, rows: FeedbackRequestRow[]) {
    if (rows.length === 0) return;
    await tx
      .insert(notifications)
      .values(
        rows.map((r) => ({
          tenantId: r.tenantId,
          customerId: r.customerId,
          type: 'system' as const,
          title: 'Quick feedback request',
          body: r.prompt,
          href: '/app',
          dedupeKey: `fbreq:${r.id}`,
        })),
      )
      .onConflictDoNothing();
  }
}
