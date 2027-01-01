import { Body, Controller, Get, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { badRequest } from '../common/errors';
import { CurrentStaff, CurrentSubscriber, Principals, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zBody, zPatch } from '../common/zod.pipe';
import { JobsService } from './jobs.service';

const JOB_TYPES = ['install', 'repair', 'survey', 'incident', 'relocation', 'maintenance', 'collection'] as const;
const zWhen = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const zText = (max: number) => z.string().trim().max(max);

const createSchema = z
  .object({
    type: z.enum(JOB_TYPES),
    title: zText(140).min(3).optional(),
    description: zText(2000).nullable().optional(),
    priority: z.enum(['normal', 'high', 'urgent']).optional(),
    customerId: z.uuid().nullable().optional(),
    siteId: z.uuid().nullable().optional(),
    nasId: z.uuid().nullable().optional(),
    incidentId: z.uuid().nullable().optional(),
    ticketId: z.uuid().nullable().optional(),
    assigneeId: z.uuid().nullable().optional(),
    address: zText(300).nullable().optional(),
    scheduledStart: zWhen.nullable().optional(),
    scheduledEnd: zWhen.nullable().optional(),
    dueAt: zWhen.nullable().optional(),
    checklist: z.array(zText(120).min(2)).max(30).optional(),
  })
  .strict()
  .refine((b) => !b.scheduledStart || !b.scheduledEnd || b.scheduledEnd > b.scheduledStart, { message: 'The end must be after the start', path: ['scheduledEnd'] });

const patchSchema = zPatch(
  z.object({
    title: zText(140).min(3),
    description: zText(2000).nullable(),
    priority: z.enum(['normal', 'high', 'urgent']),
    assigneeId: z.uuid().nullable(),
    address: zText(300).nullable(),
    scheduledStart: zWhen.nullable(),
    scheduledEnd: zWhen.nullable(),
    dueAt: zWhen.nullable(),
  }),
).strict();

const calendarSchema = z.object({ from: z.iso.date().optional(), days: z.enum(['1', '7']).default('7') }).strict();
const missedSchema = z
  .object({ reason: zText(300).min(3), scheduledStart: zWhen.optional(), scheduledEnd: zWhen.nullable().optional(), assigneeId: z.uuid().nullable().optional() })
  .strict();
const askSchema = z.object({ start: zWhen, end: zWhen, note: zText(300).nullable().optional() }).strict();
const answerSchema = z.object({ accept: z.boolean(), reply: zText(300).nullable().optional() }).strict();

const geo = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(100_000).nullable().optional() }).strict();
const statusSchema = z.object({ status: z.enum(['open', 'scheduled', 'en_route', 'on_site', 'cancelled']), at: geo.nullable().optional(), note: zText(500).nullable().optional() }).strict();
const checklistSchema = z.object({ done: z.boolean() }).strict();
const materialsSchema = z.object({ materials: z.array(z.object({ item: zText(80).min(1), qty: z.number().positive().max(100_000), unit: zText(16).nullable().optional() }).strict()).max(50) }).strict();
const noteSchema = z.object({ body: zText(1000).min(1) }).strict();
const completeSchema = z
  .object({ code: z.string().regex(/^\d{6}$/, 'The code has 6 digits').optional(), notes: zText(2000).nullable().optional(), skipSignOffReason: zText(300).min(5).nullable().optional() })
  .strict();
const listSchema = zPageQuery
  .extend({
    status: z.enum(['open', 'done', 'cancelled', 'all']).default('open'),
    mine: z.stringbool().optional(),
    unassigned: z.stringbool().optional(),
    type: z.enum(JOB_TYPES).optional(),
    assigneeId: z.uuid().optional(),
    customerId: z.uuid().optional(),
  })
  .strict();

/** Field jobs (§8.3). View: jobs.view (or your own with jobs.work); plan: jobs.manage; do: the assignee. */
@Controller('jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @RequireAnyPermission('jobs.view', 'jobs.work')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal, @Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.jobs.list(s, q);
  }

  @RequirePermissions('jobs.manage')
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) b: z.infer<typeof createSchema>) {
    return this.jobs.create(s, b);
  }

  /** Day or week (Nairobi days) by technician. Without jobs.view or jobs.manage: only your own visits. */
  @RequireAnyPermission('jobs.view', 'jobs.work', 'jobs.manage')
  @Get('calendar')
  calendar(@CurrentStaff() s: StaffPrincipal, @Query(zBody(calendarSchema)) q: z.infer<typeof calendarSchema>) {
    return this.jobs.calendar(s, { from: q.from, days: Number(q.days) });
  }

  @RequireAnyPermission('jobs.view', 'jobs.work')
  @Get(':id')
  async detail(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.jobs.assertCanSee(s, id);
    return this.jobs.detail(id, s);
  }

  @RequirePermissions('jobs.manage')
  @Patch(':id')
  update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(patchSchema)) b: z.infer<typeof patchSchema>) {
    return this.jobs.update(s, id, b);
  }

  @RequireAnyPermission('jobs.work', 'jobs.manage')
  @Post(':id/status')
  move(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(statusSchema)) b: z.infer<typeof statusSchema>) {
    return this.jobs.move(s, id, b.status, { at: b.at, note: b.note });
  }

  /** The visit did not happen. Giving it a new time at once is a manager's part. */
  @RequireAnyPermission('jobs.work', 'jobs.manage')
  @Post(':id/missed')
  missed(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(missedSchema)) b: z.infer<typeof missedSchema>) {
    return this.jobs.missed(s, id, b);
  }

  /** Say yes or no to the time a customer asked for. */
  @RequirePermissions('jobs.manage')
  @Post(':id/time-request')
  answerTime(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(answerSchema)) b: z.infer<typeof answerSchema>) {
    return this.jobs.answerTime(s, id, b);
  }

  @RequireAnyPermission('jobs.work', 'jobs.manage')
  @Put(':id/checklist/:itemId')
  checklist(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body(zBody(checklistSchema)) b: z.infer<typeof checklistSchema>) {
    return this.jobs.checklistItem(s, id, itemId, b.done);
  }

  @RequireAnyPermission('jobs.work', 'jobs.manage')
  @Put(':id/materials')
  materials(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(materialsSchema)) b: z.infer<typeof materialsSchema>) {
    return this.jobs.setMaterials(s, id, b.materials);
  }

  @RequireAnyPermission('jobs.work', 'jobs.manage')
  @Post(':id/notes')
  note(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(noteSchema)) b: z.infer<typeof noteSchema>) {
    return this.jobs.note(s, id, b.body);
  }

  @RequireAnyPermission('jobs.work', 'jobs.manage')
  @Post(':id/photos')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  photo(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: Express.Multer.File, @Body('caption') caption?: string) {
    if (!file) throw badRequest('UPLOAD_EMPTY', 'Attach the photo as multipart field "file"');
    return this.jobs.addPhoto(s, id, file, typeof caption === 'string' ? caption.trim().slice(0, 140) || null : null);
  }

  /** Photos are private (customer premises): streamed only to staff who can see the job. */
  @RequireAnyPermission('jobs.view', 'jobs.work')
  @Get(':id/photos/:index')
  async photoFile(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Param('index', ParseIntPipe) index: number, @Res() res: Response) {
    await this.jobs.assertCanSee(s, id);
    const f = await this.jobs.photo(id, index);
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.body);
  }

  @RequireAnyPermission('jobs.work', 'jobs.manage')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':id/confirm-code')
  sendCode(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.sendCode(s, id);
  }

  @RequireAnyPermission('jobs.work', 'jobs.manage')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/complete')
  complete(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(completeSchema)) b: z.infer<typeof completeSchema>) {
    return this.jobs.complete(s, id, b);
  }
}

/** "Technician on the way" and sign-off in the subscriber app. */
@Principals('subscriber')
@Controller('me/jobs')
export class MyJobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  mine(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.jobs.forCustomer(sub.id);
  }

  @Post(':id/confirm')
  confirm(@CurrentSubscriber() sub: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.confirmByCustomer(sub.id, id);
  }

  /** Ask for another visit time. Nothing changes until the ISP says yes. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/time-request')
  askTime(@CurrentSubscriber() sub: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(askSchema)) b: z.infer<typeof askSchema>) {
    return this.jobs.askTime(sub.id, id, b);
  }
}
