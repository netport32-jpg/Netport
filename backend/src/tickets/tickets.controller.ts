import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentPrincipal, CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { Principal, StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { forbidden } from '../common/errors';
import { zBody, zPatch } from '../common/zod.pipe';
import { CategoriesService } from './categories.service';
import { TicketsService } from './tickets.service';

const STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

const fieldSchema = z
  .object({
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-zA-Z0-9_]{0,39}$/),
    label: z.string().trim().min(1).max(80),
    type: z.enum(['text', 'textarea', 'select', 'date', 'number', 'tel']),
    required: z.boolean(),
    placeholder: z.string().trim().max(120).optional(),
    options: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    helpText: z.string().trim().max(200).optional(),
  })
  .strict();

const categoryCreateSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{1,39}$/),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(300).optional(),
    icon: z.string().trim().min(1).max(40).optional(),
    defaultPriority: z.enum(PRIORITIES).optional(),
    slaHours: z.number().int().min(1).max(720).optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
    subjectTemplate: z.string().trim().min(1).max(200),
    instructions: z.string().trim().max(1000).nullable().optional(),
    fields: z.array(fieldSchema).max(30).optional(),
  })
  .strict();

const categoryPatchSchema = zPatch(categoryCreateSchema);

const createSchema = z
  .object({
    categoryId: z.uuid(),
    templateData: z
      .record(z.string().max(40), z.string().max(2000))
      .refine((o) => Object.keys(o).length <= 30, 'Too many fields')
      .default({}),
    description: z.string().trim().max(2000).optional(),
    priority: z.enum(PRIORITIES).optional(),
    customerId: z.uuid().optional(),
  })
  .strict();

const listSchema = zPageQuery
  .extend({
    status: z.enum(STATUSES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    categoryId: z.uuid().optional(),
    assignedToId: z.union([z.uuid(), z.literal('unassigned')]).optional(),
    customerId: z.uuid().optional(),
    area: z.string().trim().min(1).max(60).optional(),
    needsAttention: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    search: z.string().trim().min(1).max(60).optional(),
  })
  .strict();

const myListSchema = zPageQuery.extend({ status: z.enum(STATUSES).optional() }).strict();

const updateSchema = z
  .object({ status: z.enum(STATUSES).optional(), priority: z.enum(PRIORITIES).optional() })
  .strict()
  .refine((b) => b.status || b.priority, 'Provide a status or priority');

const assignSchema = z.object({ assignedToId: z.uuid().nullable() }).strict();
/** `internal`: a private note between staff. Left out means the customer sees it. */
const commentSchema = z.object({ body: z.string().trim().min(1).max(2000), internal: z.boolean().optional() }).strict();
const bulkResolveSchema = z.object({ ids: z.array(z.uuid()).min(1).max(100) }).strict();

@Controller()
export class TicketsController {
  constructor(
    private readonly tickets: TicketsService,
    private readonly categories: CategoriesService,
  ) {}

  /** Subscribers see active categories only; staff with tickets.view see inactive too. */
  @Principals('staff', 'subscriber')
  @Get('tickets/categories')
  listCategories(@CurrentPrincipal() p: Principal) {
    if (p.type === 'platform_owner') throw forbidden();
    const staffSeesAll = p.type === 'staff' && p.permissions.has('tickets.view');
    return this.categories.list(!staffSeesAll);
  }

  @RequirePermissions('settings.manage')
  @Audit('ticket_category.create', 'ticket_category')
  @Post('tickets/categories')
  createCategory(@CurrentStaff() s: StaffPrincipal, @Body(zBody(categoryCreateSchema)) body: z.infer<typeof categoryCreateSchema>) {
    return this.categories.create(s, body);
  }

  @RequirePermissions('settings.manage')
  @Audit('ticket_category.update', 'ticket_category')
  @Patch('tickets/categories/:id')
  updateCategory(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(categoryPatchSchema)) body: z.infer<typeof categoryPatchSchema>) {
    return this.categories.update(id, body);
  }

  @RequirePermissions('settings.manage')
  @Audit('ticket_category.deactivate', 'ticket_category')
  @Delete('tickets/categories/:id')
  deactivateCategory(@Param('id', ParseUUIDPipe) id: string) {
    return this.categories.deactivate(id);
  }

  @RequirePermissions('tickets.view')
  @Get('tickets/kpis')
  kpis() {
    return this.tickets.kpis();
  }

  @RequirePermissions('tickets.view')
  @Get('tickets')
  list(@Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.tickets.list(q);
  }

  @Principals('subscriber')
  @Get('me/tickets')
  mine(@CurrentSubscriber() s: SubscriberPrincipal, @Query(zBody(myListSchema)) q: z.infer<typeof myListSchema>) {
    return this.tickets.listForCustomer(s.id, q);
  }

  /** Subscribers open their own tickets; staff with tickets.respond may open one on behalf of `customerId`. */
  @Principals('staff', 'subscriber')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('tickets')
  create(@CurrentPrincipal() p: Principal, @Body(zBody(createSchema)) body: z.infer<typeof createSchema>) {
    if (p.type !== 'staff' && p.type !== 'subscriber') throw forbidden();
    return this.tickets.create(p, body);
  }

  @RequirePermissions('tickets.resolve')
  @Audit('ticket.bulk_resolve', 'ticket')
  @Post('tickets/bulk-resolve')
  bulkResolve(@CurrentStaff() s: StaffPrincipal, @Body(zBody(bulkResolveSchema)) body: z.infer<typeof bulkResolveSchema>) {
    return this.tickets.bulkResolve(s, body.ids);
  }

  @Principals('staff', 'subscriber')
  @Get('tickets/:id')
  get(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    if (p.type === 'platform_owner') throw forbidden();
    if (p.type === 'staff' && !p.permissions.has('tickets.view')) throw forbidden();
    return this.tickets.get(id, p.type === 'subscriber' ? p.id : undefined);
  }

  /** Status resolved/closed additionally requires tickets.resolve (checked in the service). */
  @RequirePermissions('tickets.respond')
  @Audit('ticket.update', 'ticket')
  @Patch('tickets/:id')
  update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(updateSchema)) body: z.infer<typeof updateSchema>) {
    return this.tickets.update(s, id, body);
  }

  @RequirePermissions('tickets.respond')
  @Audit('ticket.assign', 'ticket')
  @Post('tickets/:id/assign')
  assign(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(assignSchema)) body: z.infer<typeof assignSchema>) {
    return this.tickets.assign(s, id, body.assignedToId);
  }

  @Principals('staff', 'subscriber')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('tickets/:id/comments')
  comment(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(commentSchema)) body: z.infer<typeof commentSchema>) {
    if (p.type !== 'staff' && p.type !== 'subscriber') throw forbidden();
    if (body.internal) {
      if (p.type !== 'staff') throw forbidden('Only staff can write private notes');
      return this.tickets.addNote(p, id, body.body);
    }
    return this.tickets.comment(p, id, body.body);
  }
}
