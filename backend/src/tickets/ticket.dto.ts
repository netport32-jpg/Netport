import type { feedbackRequests, feedbackResponses, ticketCategories, ticketEvents, ticketNotes, tickets, ticketTemplates } from '../database/schema';
import { iso } from '../marketing/segments';

export type TicketRow = typeof tickets.$inferSelect;
export type TicketEventRow = typeof ticketEvents.$inferSelect;
export type TicketCategoryRow = typeof ticketCategories.$inferSelect;
export type TicketTemplateRow = typeof ticketTemplates.$inferSelect;
export type FeedbackRequestRow = typeof feedbackRequests.$inferSelect;
export type FeedbackResponseRow = typeof feedbackResponses.$inferSelect;

/** Wire shape of a category with its smart template (matches frontend `TicketCategoryWithTemplate`). */
export function toCategoryDto(c: TicketCategoryRow, t: TicketTemplateRow | null) {
  return {
    id: c.id,
    ispId: c.tenantId,
    slug: c.slug,
    name: c.name,
    description: c.description,
    icon: c.icon,
    defaultPriority: c.defaultPriority,
    slaHours: c.slaHours,
    isActive: c.isActive,
    sortOrder: c.sortOrder,
    template: t
      ? { id: t.id, categoryId: t.categoryId, subjectTemplate: t.subjectTemplate, instructions: t.instructions, fields: t.fields }
      : null,
  };
}

export interface TicketJoin {
  customerName: string;
  customerAccount: string;
  categorySlug: string | null;
  categoryName: string | null;
  assignedToName: string | null;
}

/** Wire shape of a ticket (matches frontend `SmartTicket`). */
export function toTicketDto(t: TicketRow, j: TicketJoin, now = new Date()) {
  const open = t.status === 'open' || t.status === 'in_progress';
  return {
    id: t.id,
    ispId: t.tenantId,
    customerId: t.customerId,
    customerName: j.customerName,
    customerAccount: j.customerAccount,
    categoryId: t.categoryId,
    categorySlug: j.categorySlug,
    categoryName: j.categoryName,
    templateId: t.templateId,
    templateData: t.templateData,
    subject: t.subject,
    description: t.description,
    status: t.status,
    priority: t.priority,
    area: t.area,
    assignedTo: t.assignedToId,
    assignedToName: j.assignedToName,
    slaDueAt: iso(t.slaDueAt),
    slaBreached: open && !!t.slaDueAt && t.slaDueAt < now,
    resolvedAt: iso(t.resolvedAt),
    escalatedAt: iso(t.escalatedAt),
    /** The customer opened or replied and nobody on the team has acted yet. */
    needsAttention: open && !!t.needsStaffAt,
    /** new: nobody has touched it yet; update: the customer wrote again (or shared their location). */
    attention: open && t.needsStaffAt ? (t.status === 'open' && !t.assignedToId ? 'new' : 'update') : null,
    needsStaffAt: open ? iso(t.needsStaffAt) : null,
    /** Part of an outage: it closes when the incident is resolved. */
    incidentId: t.incidentId,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

export function toTicketEventDto(e: TicketEventRow, actorName: string | null) {
  return {
    id: e.id,
    ticketId: e.ticketId,
    type: e.type,
    actorType: e.actorType,
    actorId: e.actorId,
    actorName: actorName ?? (e.actorType === 'system' ? 'System' : null),
    body: e.body,
    data: e.data,
    createdAt: e.createdAt.toISOString(),
  };
}

/** A private note, in the same shape as the other entries of the thread. `internal` is only ever sent to staff. */
export function toTicketNoteDto(n: typeof ticketNotes.$inferSelect, authorName: string | null) {
  return {
    id: n.id,
    ticketId: n.ticketId,
    type: 'comment' as const,
    actorType: 'staff' as const,
    actorId: n.authorId,
    actorName: authorName,
    body: n.body,
    data: null,
    internal: true as const,
    createdAt: n.createdAt.toISOString(),
  };
}

/** Wire shape of a feedback request (matches frontend `FeedbackRequest`). */
export function toFeedbackRequestDto(r: FeedbackRequestRow, customerName: string | null) {
  return {
    id: r.id,
    ispId: r.tenantId,
    customerId: r.customerId,
    customerName,
    trigger: r.trigger,
    subjectType: r.subjectType,
    subjectId: r.subjectId,
    prompt: r.prompt,
    expiresAt: r.expiresAt.toISOString(),
    status: r.status === 'pending' && r.expiresAt < new Date() ? ('expired' as const) : r.status,
    recipientMode: r.recipientMode,
    segment: r.segment,
    lastReminderAt: iso(r.lastReminderAt),
    reminderCount: r.reminderCount,
    createdAt: r.createdAt.toISOString(),
  };
}

/** Wire shape of a feedback response (matches frontend `FeedbackResponse`). */
export function toFeedbackResponseDto(r: FeedbackResponseRow, customerName: string | null) {
  return {
    id: r.id,
    requestId: r.requestId,
    customerId: r.customerId,
    customerName,
    subjectType: r.subjectType,
    subjectId: r.subjectId,
    staffId: r.staffId,
    rating: r.rating,
    npsScore: r.npsScore,
    category: r.category,
    comment: r.comment,
    submittedAt: r.submittedAt.toISOString(),
  };
}
