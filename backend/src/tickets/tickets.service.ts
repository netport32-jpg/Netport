import { WebhookEvents } from '../developer/webhook-events';
import { Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  feedbackRequests,
  staffUsers,
  ticketCategories,
  ticketEvents,
  ticketNotes,
  tickets,
  ticketTemplates,
  tenantSettings,
  type TicketPriority,
  type TicketStatus,
  type TicketTemplateField,
} from '../database/schema';
import { badRequest, forbidden, notFound, unprocessable } from '../common/errors';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import { MessagingService } from '../messaging/messaging.service';
import { likePattern } from '../marketing/segments';
import { renderDescription, renderSubject } from './default-templates';
import { toTicketDto, toTicketEventDto, toTicketNoteDto, type TicketRow } from './ticket.dto';
import { IncidentsService } from '../incidents/incidents.service';
import { incidentRef } from '../incidents/incident-rules';

const HOUR = 3_600_000;
const FEEDBACK_TTL_DAYS = 14;
const MAX_OPEN_TICKETS_PER_CUSTOMER = 10;
const CLOSED_STATUSES: TicketStatus[] = ['resolved', 'closed'];
const isClosed = (s: TicketStatus) => CLOSED_STATUSES.includes(s);

type Actor = { actorType: 'staff' | 'customer'; actorId: string };
const actorOf = (p: StaffPrincipal | SubscriberPrincipal): Actor => ({
  actorType: p.type === 'staff' ? 'staff' : 'customer',
  actorId: p.id,
});

export interface TicketListFilter extends PageQuery {
  status?: TicketStatus;
  priority?: TicketPriority;
  categoryId?: string;
  assignedToId?: string;
  customerId?: string;
  area?: string;
  search?: string;
  /** Only tickets waiting for the team (new, or a customer replied). */
  needsAttention?: boolean;
}

export interface CreateTicketInput {
  categoryId: string;
  templateData: Record<string, string>;
  description?: string;
  priority?: TicketPriority;
  customerId?: string;
}

/** Validates free-form template answers against the category's field definitions. */
export function validateTemplateData(fields: TicketTemplateField[], data: Record<string, string>): Record<string, string> {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const issues: { path: string; message: string }[] = [];
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(data)) {
    const f = byKey.get(key);
    const path = `templateData.${key}`;
    if (!f) {
      issues.push({ path, message: 'Unknown field' });
      continue;
    }
    const v = raw.trim();
    if (!v) continue;
    const max = f.type === 'textarea' ? 2000 : 200;
    if (v.length > max) issues.push({ path, message: `${f.label} must be at most ${max} characters` });
    else if (f.type === 'select' && f.options?.length && !f.options.includes(v)) issues.push({ path, message: `Choose a valid option for ${f.label}` });
    else if (f.type === 'number' && !/^\d+(\.\d+)?$/.test(v)) issues.push({ path, message: `${f.label} must be a number` });
    else if (f.type === 'date' && Number.isNaN(Date.parse(v))) issues.push({ path, message: `${f.label} must be a valid date` });
    else out[key] = v;
  }
  for (const f of fields) {
    const path = `templateData.${f.key}`;
    if (f.required && !out[f.key] && !issues.some((i) => i.path === path)) issues.push({ path, message: `${f.label} is required` });
  }
  if (issues.length) throw badRequest('TEMPLATE_DATA_INVALID', 'Some ticket details are missing or invalid', { issues });
  return out;
}

@Injectable()
export class TicketsService {
  private readonly logger = new Logger(TicketsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
    private readonly incidents: IncidentsService,
    private readonly webhooks: WebhookEvents,
  ) {}

  private hookTicket(t: TicketRow) {
    return {
      id: t.id,
      customer_id: t.customerId,
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      sla_due_at: t.slaDueAt?.toISOString() ?? null,
      created_at: t.createdAt.toISOString(),
    };
  }

  private selectTickets(tx: Tx) {
    return tx
      .select({
        t: tickets,
        customerName: customers.fullName,
        customerAccount: customers.accountNumber,
        categorySlug: ticketCategories.slug,
        categoryName: ticketCategories.name,
        assignedToName: staffUsers.fullName,
      })
      .from(tickets)
      .innerJoin(customers, eq(customers.id, tickets.customerId))
      .leftJoin(ticketCategories, eq(ticketCategories.id, tickets.categoryId))
      .leftJoin(staffUsers, eq(staffUsers.id, tickets.assignedToId));
  }

  private async ticketDto(tx: Tx, id: string) {
    const [r] = await this.selectTickets(tx).where(eq(tickets.id, id));
    if (!r) throw notFound('Ticket', 'TICKET_NOT_FOUND');
    return toTicketDto(r.t, r);
  }

  private async events(tx: Tx, ticketId: string) {
    const rows = await tx
      .select({ e: ticketEvents, staffName: staffUsers.fullName, customerName: customers.fullName })
      .from(ticketEvents)
      .leftJoin(staffUsers, and(eq(ticketEvents.actorType, 'staff'), eq(staffUsers.id, ticketEvents.actorId)))
      .leftJoin(customers, and(eq(ticketEvents.actorType, 'customer'), eq(customers.id, ticketEvents.actorId)))
      .where(eq(ticketEvents.ticketId, ticketId))
      .orderBy(asc(ticketEvents.createdAt));
    return rows.map((r) => toTicketEventDto(r.e, r.staffName ?? r.customerName));
  }

  /** Staff only. Never called for a customer, and no other query reads this table. */
  private async notes(tx: Tx, ticketId: string) {
    const rows = await tx
      .select({ n: ticketNotes, authorName: staffUsers.fullName })
      .from(ticketNotes)
      .leftJoin(staffUsers, eq(staffUsers.id, ticketNotes.authorId))
      .where(eq(ticketNotes.ticketId, ticketId));
    return rows.map((r) => toTicketNoteDto(r.n, r.authorName));
  }

  async list(q: TicketListFilter) {
    const conds: SQL[] = [];
    if (q.status) conds.push(eq(tickets.status, q.status));
    if (q.priority) conds.push(eq(tickets.priority, q.priority));
    if (q.categoryId) conds.push(eq(tickets.categoryId, q.categoryId));
    if (q.assignedToId === 'unassigned') conds.push(isNull(tickets.assignedToId));
    else if (q.assignedToId) conds.push(eq(tickets.assignedToId, q.assignedToId));
    if (q.customerId) conds.push(eq(tickets.customerId, q.customerId));
    if (q.area) conds.push(ilike(tickets.area, likePattern(q.area)));
    if (q.needsAttention) conds.push(isNotNull(tickets.needsStaffAt), inArray(tickets.status, ['open', 'in_progress']));
    if (q.search) {
      const s = likePattern(q.search);
      conds.push(or(ilike(tickets.subject, s), ilike(customers.fullName, s), ilike(customers.accountNumber, s))!);
    }
    const where = conds.length ? and(...conds) : undefined;
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx
        .select({ total: count() })
        .from(tickets)
        .innerJoin(customers, eq(customers.id, tickets.customerId))
        .where(where);
      const rows = await this.selectTickets(tx).where(where).orderBy(sql`(${tickets.needsStaffAt} is not null and ${tickets.status} in ('open','in_progress')) desc`, desc(tickets.createdAt)).limit(q.limit).offset(offsetOf(q));
      return paged(
        rows.map((r) => toTicketDto(r.t, r)),
        total,
        q,
      );
    });
  }

  listForCustomer(customerId: string, q: PageQuery & { status?: TicketStatus }) {
    const where = and(eq(tickets.customerId, customerId), q.status ? eq(tickets.status, q.status) : undefined);
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(tickets).where(where);
      const rows = await this.selectTickets(tx).where(where).orderBy(desc(tickets.createdAt)).limit(q.limit).offset(offsetOf(q));
      return paged(
        rows.map((r) => toTicketDto(r.t, r)),
        total,
        q,
      );
    });
  }

  /** Subscribers only ever see their own tickets (404 otherwise), and never the private notes on them. */
  get(id: string, customerId?: string) {
    return this.db.tx(async (tx) => {
      const [r] = await this.selectTickets(tx).where(and(eq(tickets.id, id), customerId ? eq(tickets.customerId, customerId) : undefined));
      if (!r) throw notFound('Ticket', 'TICKET_NOT_FOUND');
      const events = await this.events(tx, id);
      if (customerId) return { ...toTicketDto(r.t, r), events };
      const thread = [...events, ...(await this.notes(tx, id))].sort((x, y) => x.createdAt.localeCompare(y.createdAt));
      return { ...toTicketDto(r.t, r), events: thread };
    });
  }

  async create(p: StaffPrincipal | SubscriberPrincipal, input: CreateTicketInput) {
    let customerId: string;
    if (p.type === 'staff') {
      if (!p.permissions.has('tickets.respond')) throw forbidden();
      if (!input.customerId) throw badRequest('CUSTOMER_REQUIRED', 'Choose the customer this ticket is for');
      customerId = input.customerId;
    } else {
      if (input.customerId && input.customerId !== p.id) throw forbidden();
      customerId = p.id;
    }
    return this.db.tx(async (tx) => {
      const [c] = await tx
        .select({ id: customers.id })
        .from(customers)
        .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');

      if (p.type === 'subscriber') {
        const [{ open }] = await tx
          .select({ open: count() })
          .from(tickets)
          .where(and(eq(tickets.customerId, customerId), inArray(tickets.status, ['open', 'in_progress'])));
        if (open >= MAX_OPEN_TICKETS_PER_CUSTOMER) {
          throw unprocessable('TOO_MANY_OPEN_TICKETS', 'You have too many open tickets. Please wait for us to respond to the existing ones.');
        }
      }

      const [cat] = await tx
        .select({ c: ticketCategories, t: ticketTemplates })
        .from(ticketCategories)
        .leftJoin(ticketTemplates, eq(ticketTemplates.categoryId, ticketCategories.id))
        .where(and(eq(ticketCategories.id, input.categoryId), eq(ticketCategories.isActive, true)));
      if (!cat) throw notFound('Ticket category', 'TICKET_CATEGORY_NOT_FOUND');

      const fields = cat.t?.fields ?? [];
      const data = validateTemplateData(fields, input.templateData);
      const description = [renderDescription(fields, data), input.description?.trim()].filter(Boolean).join('\n\n');
      if (!description) throw badRequest('DESCRIPTION_REQUIRED', 'Describe the issue');
      const subject = ((cat.t ? renderSubject(cat.t.subjectTemplate, data) : '') || cat.c.name).slice(0, 200);
      const now = Date.now();

      const [row] = await tx
        .insert(tickets)
        .values({
          tenantId: p.tenantId,
          customerId,
          categoryId: cat.c.id,
          templateId: cat.t?.id ?? null,
          templateData: data,
          subject,
          description,
          priority: input.priority ?? cat.c.defaultPriority,
          area: data.area ?? null,
          slaDueAt: new Date(now + cat.c.slaHours * HOUR),
          // A customer's ticket waits for the team; one staff opened for them doesn't.
          needsStaffAt: p.type === 'subscriber' ? new Date(now) : null,
        })
        .returning();
      await tx.insert(ticketEvents).values({ tenantId: p.tenantId, ticketId: row.id, ...actorOf(p), type: 'created' });
      await this.webhooks.emit(tx, p.tenantId, 'ticket.created', this.hookTicket(row));
      await this.linkOpenIncident(tx, p.tenantId, row.id, customerId);
      return this.ticketDto(tx, row.id);
    });
  }

  /**
   * A ticket the support assistant opens for a verified subscriber (§9.3): the category by
   * slug (falls back to general support), a free-text description with the diagnostics the
   * server collected, and no template form to fill in.
   */
  async createFromAssistant(
    tenantId: string,
    customerId: string,
    input: { categorySlug: string; subject: string; description: string },
    openedBy = 'Opened by the support assistant',
  ) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [{ open }] = await tx
        .select({ open: count() })
        .from(tickets)
        .where(and(eq(tickets.customerId, customerId), inArray(tickets.status, ['open', 'in_progress'])));
      if (open >= MAX_OPEN_TICKETS_PER_CUSTOMER) throw unprocessable('TOO_MANY_OPEN_TICKETS', 'This customer already has many open tickets.');
      const cats = await tx.select().from(ticketCategories).where(eq(ticketCategories.isActive, true)).orderBy(asc(ticketCategories.sortOrder));
      const cat = cats.find((c) => c.slug === input.categorySlug) ?? cats.find((c) => c.slug === 'general') ?? cats[0];
      if (!cat) throw notFound('Ticket category', 'TICKET_CATEGORY_NOT_FOUND');
      const [row] = await tx
        .insert(tickets)
        .values({
          tenantId,
          customerId,
          categoryId: cat.id,
          templateId: null,
          templateData: {},
          subject: input.subject.slice(0, 200) || cat.name,
          description: input.description.slice(0, 4000),
          priority: cat.defaultPriority,
          slaDueAt: new Date(Date.now() + cat.slaHours * HOUR),
          needsStaffAt: new Date(),
        })
        .returning();
      await tx.insert(ticketEvents).values({ tenantId, ticketId: row.id, actorType: 'customer', actorId: customerId, type: 'created', body: openedBy });
      await this.webhooks.emit(tx, tenantId, 'ticket.created', this.hookTicket(row));
      const incidentId = await this.linkOpenIncident(tx, tenantId, row.id, customerId);
      return { id: row.id, subject: row.subject, categoryName: cat.name, slaDueAt: row.slaDueAt, incidentId };
    });
  }

  /** Raised during an outage that already covers this customer: it joins the incident and closes with it (§8.2). */
  private async linkOpenIncident(tx: Tx, tenantId: string, ticketId: string, customerId: string): Promise<string | null> {
    const incident = await this.incidents.openIncidentFor(tx, tenantId, customerId);
    if (!incident) return null;
    await tx.update(tickets).set({ incidentId: incident.id }).where(eq(tickets.id, ticketId));
    await tx.insert(ticketEvents).values({
      tenantId,
      ticketId,
      actorType: 'system',
      type: 'comment',
      body: `Linked to outage ${incidentRef(incident.number)}: we already know about it and will update you when it's fixed.`,
      data: { incidentId: incident.id },
    });
    return incident.id;
  }

  async update(s: StaffPrincipal, id: string, input: { status?: TicketStatus; priority?: TicketPriority }) {
    if (input.status && isClosed(input.status) && !s.permissions.has('tickets.resolve')) {
      throw forbidden('Resolving or closing tickets requires the tickets.resolve permission');
    }
    const { dto, resolved } = await this.db.tx(async (tx) => {
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, id)).for('update');
      if (!t) throw notFound('Ticket', 'TICKET_NOT_FOUND');
      const patch: Partial<typeof tickets.$inferInsert> = {};
      const events: (typeof ticketEvents.$inferInsert)[] = [];
      const base = { tenantId: s.tenantId, ticketId: t.id, ...actorOf(s) };
      if (input.priority && input.priority !== t.priority) {
        patch.priority = input.priority;
        events.push({ ...base, type: 'priority_changed', data: { from: t.priority, to: input.priority } });
      }
      let resolvedNow = false;
      if (input.status && input.status !== t.status) {
        patch.status = input.status;
        if (isClosed(input.status) && !isClosed(t.status)) patch.resolvedAt = new Date();
        if (!isClosed(input.status) && isClosed(t.status)) patch.resolvedAt = null;
        resolvedNow = input.status === 'resolved' && !isClosed(t.status);
        events.push({ ...base, type: 'status_changed', data: { from: t.status, to: input.status } });
      }
      if (events.length) {
        patch.needsStaffAt = null;
        const [updated] = await tx.update(tickets).set(patch).where(eq(tickets.id, id)).returning();
        await tx.insert(ticketEvents).values(events);
        if (resolvedNow) await this.requestFeedback(tx, [updated]);
      }
      return { dto: await this.ticketDto(tx, id), resolved: resolvedNow ? [t] : [] };
    });
    await this.notifyResolved(resolved);
    return dto;
  }

  async bulkResolve(s: StaffPrincipal, ids: string[]) {
    const resolved = await this.db.tx(async (tx) => {
      const rows = await tx
        .update(tickets)
        .set({ status: 'resolved', resolvedAt: new Date(), needsStaffAt: null })
        .where(and(inArray(tickets.id, ids), inArray(tickets.status, ['open', 'in_progress'])))
        .returning();
      if (rows.length === 0) return rows;
      await tx.insert(ticketEvents).values(
        rows.map((t) => ({
          tenantId: s.tenantId,
          ticketId: t.id,
          ...actorOf(s),
          type: 'status_changed' as const,
          data: { to: 'resolved', bulk: true },
        })),
      );
      await this.requestFeedback(tx, rows);
      return rows;
    });
    await this.notifyResolved(resolved);
    return { count: resolved.length };
  }

  async assign(s: StaffPrincipal, id: string, assignedToId: string | null) {
    return this.db.tx(async (tx) => {
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, id)).for('update');
      if (!t) throw notFound('Ticket', 'TICKET_NOT_FOUND');
      let assigneeName: string | null = null;
      if (assignedToId) {
        const [staff] = await tx
          .select({ name: staffUsers.fullName })
          .from(staffUsers)
          .where(and(eq(staffUsers.id, assignedToId), eq(staffUsers.tenantId, s.tenantId), eq(staffUsers.status, 'active')));
        if (!staff) throw unprocessable('ASSIGNEE_INVALID', 'Assignee must be an active staff member');
        assigneeName = staff.name;
      }
      if (t.assignedToId === assignedToId) return this.ticketDto(tx, id);
      const startWork = !!assignedToId && t.status === 'open';
      await tx
        .update(tickets)
        .set({ assignedToId, needsStaffAt: null, ...(startWork ? { status: 'in_progress' as const } : {}) })
        .where(eq(tickets.id, id));
      const base = { tenantId: s.tenantId, ticketId: id, ...actorOf(s) };
      await tx.insert(ticketEvents).values([
        { ...base, type: 'assigned', data: { from: t.assignedToId, to: assignedToId, assigneeName } },
        ...(startWork ? [{ ...base, type: 'status_changed' as const, data: { from: t.status, to: 'in_progress' } }] : []),
      ]);
      return this.ticketDto(tx, id);
    });
  }

  /**
   * A note only staff can see. It leaves the ticket itself alone: the customer is not told, the
   * ticket still waits for a reply, and nothing the customer can see (not even "updated") changes.
   */
  async addNote(s: StaffPrincipal, id: string, body: string) {
    if (!s.permissions.has('tickets.respond')) throw forbidden();
    return this.db.tx(async (tx) => {
      const [t] = await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, id));
      if (!t) throw notFound('Ticket', 'TICKET_NOT_FOUND');
      const [n] = await tx.insert(ticketNotes).values({ tenantId: s.tenantId, ticketId: id, authorId: s.id, body }).returning();
      return toTicketNoteDto(n, s.name);
    });
  }

  /** Staff (tickets.respond) or the ticket's owner. A subscriber reply re-opens a resolved ticket. */
  async comment(p: StaffPrincipal | SubscriberPrincipal, id: string, body: string) {
    if (p.type === 'staff' && !p.permissions.has('tickets.respond')) throw forbidden();
    const { event, ticket } = await this.db.tx(async (tx) => {
      const [t] = await tx
        .select()
        .from(tickets)
        .where(and(eq(tickets.id, id), p.type === 'subscriber' ? eq(tickets.customerId, p.id) : undefined))
        .for('update');
      if (!t) throw notFound('Ticket', 'TICKET_NOT_FOUND');
      if (p.type === 'subscriber' && t.status === 'closed') {
        throw unprocessable('TICKET_CLOSED', 'This ticket is closed. Please open a new ticket.');
      }
      const base = { tenantId: p.tenantId, ticketId: id, ...actorOf(p) };
      const [e] = await tx
        .insert(ticketEvents)
        .values({ ...base, type: 'comment', body })
        .returning();
      // A customer reply waits for the team again; a staff reply answers it.
      const needsStaffAt = p.type === 'subscriber' ? new Date() : null;
      if (p.type === 'subscriber' && t.status === 'resolved') {
        await tx.update(tickets).set({ status: 'open', resolvedAt: null, needsStaffAt }).where(eq(tickets.id, id));
        await tx.insert(ticketEvents).values({ ...base, type: 'status_changed', data: { from: 'resolved', to: 'open', reason: 'customer_reply' } });
      } else {
        await tx.update(tickets).set({ updatedAt: new Date(), needsStaffAt }).where(eq(tickets.id, id));
      }
      return { event: e, ticket: t };
    });
    if (p.type === 'staff') {
      await this.messaging
        .notifyTemplated({
          tenantId: ticket.tenantId,
          customerId: ticket.customerId,
          eventKey: 'ticket_update',
          vars: { name: 'there', plan: '', amount: '', account: '', paybill: '', due_date: '' },
          href: '/app/support',
          dedupeKey: `ticket_reply:${event.id}`,
        })
        .catch((err: unknown) => this.logger.error({ err, ticketId: id }, 'Failed to notify customer of ticket reply'));
    }
    return toTicketEventDto(event, p.name);
  }

  async kpis() {
    return this.db.tx(async (tx) => {
      const [settings] = await tx.select({ tz: tenantSettings.timezone }).from(tenantSettings).limit(1);
      const tz = settings?.tz ?? 'Africa/Nairobi';
      const startOfDay = sql`(date_trunc('day', now() at time zone ${tz}) at time zone ${tz})`;
      const [k] = await tx
        .select({
          total: sql<number>`count(*)::int`,
          open: sql<number>`count(*) filter (where ${tickets.status} = 'open')::int`,
          inProgress: sql<number>`count(*) filter (where ${tickets.status} = 'in_progress')::int`,
          resolved: sql<number>`count(*) filter (where ${tickets.status} in ('resolved', 'closed'))::int`,
          resolvedToday: sql<number>`count(*) filter (where ${tickets.resolvedAt} >= ${startOfDay})::int`,
          breachedSla: sql<number>`count(*) filter (where ${tickets.status} in ('open', 'in_progress') and ${tickets.slaDueAt} < now())::int`,
          avgResolutionHours: sql<number | null>`round((avg(extract(epoch from ${tickets.resolvedAt} - ${tickets.createdAt}) / 3600) filter (where ${tickets.resolvedAt} is not null and ${tickets.resolvedAt} > now() - interval '90 days'))::numeric, 1)::float8`,
        })
        .from(tickets);
      const byCategory = await tx
        .select({
          categoryId: tickets.categoryId,
          slug: ticketCategories.slug,
          name: ticketCategories.name,
          count: sql<number>`count(*)::int`,
          open: sql<number>`count(*) filter (where ${tickets.status} in ('open', 'in_progress'))::int`,
        })
        .from(tickets)
        .leftJoin(ticketCategories, eq(ticketCategories.id, tickets.categoryId))
        .groupBy(tickets.categoryId, ticketCategories.slug, ticketCategories.name)
        .orderBy(desc(sql`count(*)`));
      return {
        ...k,
        avgResolutionHours: k.avgResolutionHours ?? 0,
        overdueSLA: k.breachedSla,
        byCategory: byCategory.map((c) => ({ ...c, slug: c.slug ?? 'uncategorised', name: c.name ?? 'Uncategorised' })),
      };
    });
  }

  /** CSAT request per resolved ticket; the partial unique index makes re-resolving a no-op. */
  private async requestFeedback(tx: Tx, rows: TicketRow[]) {
    if (rows.length === 0) return;
    const expiresAt = new Date(Date.now() + FEEDBACK_TTL_DAYS * 24 * HOUR);
    await tx
      .insert(feedbackRequests)
      .values(
        rows.map((t) => ({
          tenantId: t.tenantId,
          customerId: t.customerId,
          trigger: 'ticket_resolved' as const,
          subjectType: 'ticket' as const,
          subjectId: t.id,
          prompt: `How did we do resolving "${t.subject}"?`.slice(0, 300),
          expiresAt,
        })),
      )
      .onConflictDoNothing();
  }

  private async notifyResolved(rows: TicketRow[]) {
    for (const t of rows) {
      await this.db
        .withTenant(t.tenantId, (tx) => this.webhooks.emit(tx, t.tenantId, 'ticket.resolved', { ...this.hookTicket(t), status: 'resolved', resolved_at: new Date().toISOString() }))
        .catch(() => undefined);
      await this.messaging
        .notifyCustomer({
          tenantId: t.tenantId,
          customerId: t.customerId,
          type: 'system',
          title: 'Ticket resolved',
          body: `"${t.subject}" has been resolved. Tell us how we did.`,
          href: '/app/support',
          dedupeKey: `ticket_resolved:${t.id}`,
        })
        .catch((err: unknown) => this.logger.error({ err, ticketId: t.id }, 'Failed to notify customer of resolution'));
    }
  }
}
