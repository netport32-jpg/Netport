import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors';
import { nextTenantNumber } from '../common/numbering';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  feedbackRequests,
  incidents,
  jobEvents,
  jobs,
  nasDevices,
  OPEN_JOB_STATUSES,
  radiusSessions,
  sites,
  staffUsers,
  tenants,
  tickets,
  type GeoPoint,
  type JobEventType,
  type JobMaterial,
  type JobPriority,
  type JobStatus,
  type JobType,
} from '../database/schema';
import { incidentRef } from '../incidents/incident-rules';
import { plausiblePoint } from '../common/geo';
import { MAX_ACCURACY_M, seesHomes } from '../customers/customer-location.service';
import { IncidentsService, type IncidentRow } from '../incidents/incidents.service';
import { MessagingService } from '../messaging/messaging.service';
import { ispName } from '../tenancy/isp-name';
import { tenantUrl } from '../tenancy/portal-url';
import { UploadsService } from '../uploads/uploads.service';
import {
  canMove,
  CONFIRM_CODE_TTL_MS,
  CONFIRM_MAX_ATTEMPTS,
  confirmCodeMatches,
  defaultChecklist,
  defaultDue,
  firstName,
  hashConfirmCode,
  JOB_TYPE_LABEL,
  jobRef,
  needsCustomerSignOff,
  newConfirmCode,
} from './job-rules';

const MAX_PHOTOS = 12;
const CODE_RESEND_MS = 60_000;

export type JobRow = typeof jobs.$inferSelect;

/**
 * Modules that follow a job register here at start (no import cycle). The first two run inside the
 * job's own transaction, each on its own savepoint: a failing listener is logged and never stops
 * the technician. `afterDone` runs once the job is really saved.
 */
export interface JobListener {
  onDone?: (tx: Tx, job: JobRow, signedOff: boolean) => Promise<void>;
  onCancelled?: (tx: Tx, job: JobRow) => Promise<void>;
  afterDone?: (job: JobRow) => void;
}

type Actor = { type: 'staff'; id: string } | { type: 'customer'; id: string } | { type: 'system' };

export interface JobInput {
  type: JobType;
  title?: string;
  description?: string | null;
  priority?: JobPriority;
  customerId?: string | null;
  siteId?: string | null;
  nasId?: string | null;
  incidentId?: string | null;
  ticketId?: string | null;
  assigneeId?: string | null;
  address?: string | null;
  scheduledStart?: Date | null;
  scheduledEnd?: Date | null;
  dueAt?: Date | null;
  checklist?: string[];
}

export type JobPatch = Partial<Pick<JobInput, 'title' | 'description' | 'priority' | 'assigneeId' | 'address' | 'scheduledStart' | 'scheduledEnd' | 'dueAt'>>;

const can = (s: StaffPrincipal, code: string) => s.isOwner || s.permissions.has(code);

/**
 * Field jobs (§8.3): installs, repairs, surveys and outage tasks with a schedule, an assignee, a
 * checklist, materials, photos, GPS check-in and the customer's sign-off. The customer sees
 * "Peter is on the way" — the answer to "I paid and nobody came".
 */
const JOB_NOUN: Record<JobType, string> = {
  install: 'installation',
  repair: 'repair',
  survey: 'site survey',
  incident: 'outage',
  relocation: 'relocation',
  maintenance: 'maintenance',
};

@Injectable()
export class JobsService implements OnModuleInit {
  private readonly logger = new Logger(JobsService.name);
  private readonly listeners: JobListener[] = [];

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
    private readonly uploads: UploadsService,
    private readonly incidentsSvc: IncidentsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.incidentsSvc.subscribe({
      onConfirmed: async (i) => {
        await this.fromIncident(i);
      },
      onResolved: async (i) => {
        await this.incidentResolved(i);
      },
    });
  }

  subscribe(l: JobListener): void {
    this.listeners.push(l);
  }

  private async tell(tx: Tx, job: JobRow, run: (l: JobListener, sp: Tx) => Promise<void> | undefined) {
    for (const l of this.listeners) {
      try {
        await tx.transaction(async (sp) => run(l, sp));
      } catch (err) {
        this.logger.error({ err, job: job.id }, 'Job listener failed');
      }
    }
  }

  // ---------------------------------------------------------------- helpers

  private async event(tx: Tx, j: Pick<JobRow, 'id' | 'tenantId'>, type: JobEventType, actor: Actor, body?: string | null, data?: Record<string, unknown>) {
    await tx.insert(jobEvents).values({ tenantId: j.tenantId, jobId: j.id, type, actorType: actor.type, actorId: actor.type === 'system' ? null : actor.id, body: body ?? null, data: data ?? null });
  }

  private async load(tx: Tx, id: string, lock = false): Promise<JobRow> {
    const q = tx.select().from(jobs).where(eq(jobs.id, id));
    const [j] = lock ? await q.for('update') : await q;
    if (!j) throw notFound('Job', 'JOB_NOT_FOUND');
    return j;
  }

  /** The assignee works it; managers can do anything to it. */
  private assertWorker(s: StaffPrincipal, j: JobRow) {
    if (can(s, 'jobs.manage')) return;
    if (can(s, 'jobs.work') && j.assigneeId === s.id) return;
    throw forbidden('Only the assigned technician or a manager can update this job', 'JOB_NOT_YOURS');
  }

  private async assertStaff(tx: Tx, staffId: string) {
    const [u] = await tx.select({ id: staffUsers.id, status: staffUsers.status }).from(staffUsers).where(eq(staffUsers.id, staffId));
    if (!u || u.status !== 'active') throw unprocessable('ASSIGNEE_INVALID', 'Pick an active staff member');
  }

  private async notifyAssignee(tenantId: string, jobId: string) {
    const info = await this.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx
        .select({ j: jobs, name: staffUsers.fullName, phone: staffUsers.phone, email: staffUsers.email, slug: tenants.slug })
        .from(jobs)
        .innerJoin(staffUsers, eq(staffUsers.id, jobs.assigneeId))
        .innerJoin(tenants, eq(tenants.id, jobs.tenantId))
        .where(eq(jobs.id, jobId));
      return r;
    });
    if (!info) return;
    const { j } = info;
    const when = j.scheduledStart ? ` on ${j.scheduledStart.toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' })}` : '';
    const where = j.address ? ` at ${j.address}` : '';
    const text = `${jobRef(j.number)} ${JOB_TYPE_LABEL[j.type]}: ${j.title}${when}${where}.`;
    const link = tenantUrl(info.slug, `/admin/jobs/${j.id}`);
    const key = `job-assign:${j.id}:${j.assigneeId}`;
    if (info.phone) {
      await this.messaging
        .queueSms(info.phone, `${text} ${link}`, { jobId: key, tenantId, messageClass: 'staff', relatedType: 'job', relatedId: j.id })
        .catch((err) => this.logger.error({ err, job: j.id }, 'Failed to queue job SMS'));
    }
    if (info.email)
      await this.messaging
      .queueEmail({ to: info.email, subject: `${jobRef(j.number)} assigned to you: ${j.title}`, text: `${text}\n\nOpen the job: ${link}` }, `${key}:email`, { tenantId, messageClass: 'staff', urgent: true })
      .catch((err) => this.logger.error({ err, job: j.id }, 'Failed to queue job email'));
  }

  // ---------------------------------------------------------------- create / plan

  async create(s: StaffPrincipal, input: JobInput) {
    const job = await this.db.tx((tx) => this.createIn(tx, s, input));
    await this.announce(job);
    return this.detail(job.id);
  }

  /** After the job is saved: the audit line and the message to the technician. */
  async announce(job: JobRow) {
    await this.audit.record({ action: 'job.created', targetType: 'job', targetId: job.id, metadata: { ref: jobRef(job.number), type: job.type } });
    if (job.assigneeId) await this.notifyAssignee(job.tenantId, job.id);
  }

  /** Makes the job inside the caller's transaction; call `announce` once that is committed. */
  async createIn(tx: Tx, s: StaffPrincipal, input: JobInput): Promise<JobRow> {
    const nasId = input.nasId ?? null;
    let customerId = input.customerId ?? null;
    let siteId = input.siteId ?? null;
    let title = input.title?.trim();
    let address = input.address ?? null;
    if (input.ticketId) {
      const [t] = await tx.select({ customerId: tickets.customerId, subject: tickets.subject, area: tickets.area }).from(tickets).where(eq(tickets.id, input.ticketId));
      if (!t) throw notFound('Ticket', 'TICKET_NOT_FOUND');
      customerId ??= t.customerId;
      title ||= t.subject;
      address ??= t.area;
    }
    if (input.incidentId) {
      const [i] = await tx.select({ id: incidents.id }).from(incidents).where(eq(incidents.id, input.incidentId));
      if (!i) throw notFound('Outage', 'INCIDENT_NOT_FOUND');
    }
    if (customerId) {
      const [c] = await tx.select({ address: customers.address, deletedAt: customers.deletedAt }).from(customers).where(eq(customers.id, customerId));
      if (!c || c.deletedAt) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      address ??= c.address;
    }
    if (nasId && !siteId) {
      const [n] = await tx.select({ siteId: nasDevices.siteId }).from(nasDevices).where(eq(nasDevices.id, nasId));
      if (!n) throw notFound('Router', 'NAS_NOT_FOUND');
      siteId = n.siteId;
    }
    if (siteId) {
      const [st] = await tx.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId));
      if (!st) throw notFound('Site', 'SITE_NOT_FOUND');
    }
    if (input.assigneeId) await this.assertStaff(tx, input.assigneeId);
    if (!title) throw unprocessable('JOB_TITLE_REQUIRED', 'Give the job a short title');
    const priority = input.priority ?? 'normal';
    const [j] = await tx
      .insert(jobs)
      .values({
        tenantId: s.tenantId,
        number: await nextTenantNumber(tx, jobs, s.tenantId, 'job'),
        type: input.type,
        status: input.assigneeId ? 'scheduled' : 'open',
        priority,
        title,
        description: input.description ?? null,
        customerId,
        siteId,
        nasId,
        incidentId: input.incidentId ?? null,
        ticketId: input.ticketId ?? null,
        assigneeId: input.assigneeId ?? null,
        address,
        scheduledStart: input.scheduledStart ?? null,
        scheduledEnd: input.scheduledEnd ?? null,
        dueAt: input.dueAt ?? defaultDue(priority),
        checklist: defaultChecklist(input.type, input.checklist),
        createdById: s.id,
      })
      .returning();
    await this.event(tx, j, 'created', { type: 'staff', id: s.id }, null, { type: j.type });
    if (j.assigneeId) await this.event(tx, j, 'assigned', { type: 'staff', id: s.id }, null, { assigneeId: j.assigneeId });
    return j;
  }

  async update(s: StaffPrincipal, id: string, patch: JobPatch) {
    const reassigned = await this.db.tx(async (tx) => {
      const j = await this.load(tx, id, true);
      if (j.status === 'done' || j.status === 'cancelled') throw conflict('JOB_CLOSED', `This job is ${j.status}`);
      if (patch.assigneeId) await this.assertStaff(tx, patch.assigneeId);
      const assigneeChanged = patch.assigneeId !== undefined && patch.assigneeId !== j.assigneeId;
      const scheduleChanged = patch.scheduledStart !== undefined || patch.scheduledEnd !== undefined;
      const status: JobStatus = assigneeChanged && patch.assigneeId && j.status === 'open' ? 'scheduled' : assigneeChanged && !patch.assigneeId && j.status === 'scheduled' ? 'open' : j.status;
      await tx
        .update(jobs)
        .set({
          ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
          ...(patch.address !== undefined ? { address: patch.address } : {}),
          ...(patch.scheduledStart !== undefined ? { scheduledStart: patch.scheduledStart } : {}),
          ...(patch.scheduledEnd !== undefined ? { scheduledEnd: patch.scheduledEnd } : {}),
          ...(patch.dueAt !== undefined ? { dueAt: patch.dueAt } : {}),
          ...(assigneeChanged ? { assigneeId: patch.assigneeId } : {}),
          status,
        })
        .where(eq(jobs.id, id));
      if (assigneeChanged) await this.event(tx, j, 'assigned', { type: 'staff', id: s.id }, null, { from: j.assigneeId, to: patch.assigneeId });
      if (scheduleChanged) await this.event(tx, j, 'scheduled', { type: 'staff', id: s.id }, null, { start: patch.scheduledStart ?? j.scheduledStart, end: patch.scheduledEnd ?? j.scheduledEnd });
      return assigneeChanged && !!patch.assigneeId;
    });
    if (reassigned) await this.notifyAssignee(s.tenantId, id);
    return this.detail(id);
  }

  // ---------------------------------------------------------------- field progress

  async move(s: StaffPrincipal, id: string, to: JobStatus, o: { at?: GeoPoint | null; note?: string | null } = {}) {
    if (to === 'done') throw badRequest('USE_COMPLETE', 'Use complete to finish a job');
    const { job, tellCustomer } = await this.db.tx(async (tx) => {
      const j = await this.load(tx, id, true);
      if (to === 'cancelled') {
        if (!can(s, 'jobs.manage')) throw forbidden('Only a manager can cancel a job', 'MISSING_PERMISSION');
      } else this.assertWorker(s, j);
      if (j.status === to) return { job: j, tellCustomer: false };
      if (!canMove(j.status, to)) throw conflict('JOB_BAD_MOVE', `A job that is ${j.status.replace('_', ' ')} can't go to ${to.replace('_', ' ')}`);
      if ((to === 'en_route' || to === 'on_site') && !j.assigneeId) throw unprocessable('JOB_UNASSIGNED', 'Assign the job first');
      const now = new Date();
      const checkIn = to === 'on_site' && o.at ? { lat: o.at.lat, lng: o.at.lng, accuracyM: o.at.accuracyM ?? null, at: now.toISOString() } : undefined;
      const [next] = await tx
        .update(jobs)
        .set({
          status: to,
          ...(to === 'en_route' ? { enRouteAt: now } : {}),
          ...(to === 'on_site' ? { arrivedAt: now, ...(checkIn ? { checkIn } : {}) } : {}),
          ...(to === 'cancelled' ? { cancelledAt: now, completionNotes: o.note ?? null } : {}),
        })
        .where(eq(jobs.id, id))
        .returning();
      await this.event(tx, j, checkIn ? 'check_in' : 'status', { type: 'staff', id: s.id }, o.note ?? null, { from: j.status, to, ...(checkIn ? { at: checkIn } : {}) });
      // The technician is standing at the home: that fix places the customer on the map (unless a
      // staff pin is already there, or the phone could only guess).
      if (checkIn && j.customerId && plausiblePoint(checkIn.lat, checkIn.lng) && (checkIn.accuracyM == null || checkIn.accuracyM <= MAX_ACCURACY_M)) {
        await tx
          .update(customers)
          .set({
            latitude: checkIn.lat,
            longitude: checkIn.lng,
            locationAccuracyM: checkIn.accuracyM == null ? null : Math.round(checkIn.accuracyM),
            locationSource: 'install',
            locatedAt: now,
          })
          .where(and(eq(customers.id, j.customerId), or(isNull(customers.locationSource), inArray(customers.locationSource, ['install', 'customer', 'import']))));
      }
      if (to === 'cancelled') await this.tell(tx, next, (l, sp) => l.onCancelled?.(sp, next));
      return { job: next, tellCustomer: to === 'en_route' && !!j.customerId };
    });
    if (tellCustomer) await this.tellOnTheWay(job).catch((err) => this.logger.error({ err, job: id }, 'On-the-way notice failed'));
    return this.detail(id);
  }

  /**
   * Cancels a job because what it was for is over (the request it belongs to was cancelled). The
   * caller has checked that the person may do that. Its listeners are not told: the caller knows.
   */
  async cancelIn(tx: Tx, s: StaffPrincipal, id: string, note: string) {
    const j = await this.load(tx, id, true);
    if (!canMove(j.status, 'cancelled')) return;
    await tx.update(jobs).set({ status: 'cancelled', cancelledAt: new Date(), completionNotes: note }).where(eq(jobs.id, id));
    await this.event(tx, j, 'status', { type: 'staff', id: s.id }, note, { from: j.status, to: 'cancelled' });
  }

  /** "Peter from Kasa Net is on the way": once per job, in the app and by SMS. */
  private async tellOnTheWay(j: JobRow) {
    const info = await this.db.withTenant(j.tenantId, async (tx) => {
      const [t] = j.assigneeId ? await tx.select({ name: staffUsers.fullName }).from(staffUsers).where(eq(staffUsers.id, j.assigneeId)) : [];
      const [c] = await tx.select({ phone: customers.phone }).from(customers).where(eq(customers.id, j.customerId!));
      return { tech: firstName(t?.name), phone: c?.phone ?? null, isp: await ispName(tx, j.tenantId) };
    });
    const body = `${info.tech} from ${info.isp} is on the way for your ${JOB_TYPE_LABEL[j.type].toLowerCase()} (${jobRef(j.number)}).`;
    await this.messaging.notifyCustomer({
      tenantId: j.tenantId,
      customerId: j.customerId!,
      type: 'system',
      title: 'Technician on the way',
      body,
      href: '/app',
      dedupeKey: `job-otw:${j.id}`,
      smsTo: info.phone,
      smsBody: body,
      respectPrefs: false,
      messageClass: 'lifecycle',
    });
  }

  async checklistItem(s: StaffPrincipal, id: string, itemId: string, done: boolean) {
    await this.db.tx(async (tx) => {
      const j = await this.load(tx, id, true);
      this.assertWorker(s, j);
      if (j.status === 'done' || j.status === 'cancelled') throw conflict('JOB_CLOSED', `This job is ${j.status}`);
      const item = j.checklist.find((i) => i.id === itemId);
      if (!item) throw notFound('Checklist item', 'CHECKLIST_ITEM_NOT_FOUND');
      if (item.done === done) return;
      const checklist = j.checklist.map((i) => (i.id === itemId ? { ...i, done, doneAt: done ? new Date().toISOString() : null } : i));
      await tx.update(jobs).set({ checklist }).where(eq(jobs.id, id));
      await this.event(tx, j, 'checklist', { type: 'staff', id: s.id }, item.label, { done });
    });
    return this.detail(id);
  }

  async setMaterials(s: StaffPrincipal, id: string, materials: JobMaterial[]) {
    await this.db.tx(async (tx) => {
      const j = await this.load(tx, id, true);
      this.assertWorker(s, j);
      if (j.status === 'cancelled') throw conflict('JOB_CLOSED', 'This job is cancelled');
      await tx.update(jobs).set({ materials }).where(eq(jobs.id, id));
      await this.event(tx, j, 'materials', { type: 'staff', id: s.id }, null, { count: materials.length });
    });
    return this.detail(id);
  }

  async addPhoto(s: StaffPrincipal, id: string, file: { buffer: Buffer; size: number }, caption?: string | null) {
    const j = await this.db.tx(async (tx) => {
      const row = await this.load(tx, id);
      this.assertWorker(s, row);
      if (row.photos.length >= MAX_PHOTOS) throw unprocessable('JOB_PHOTOS_FULL', `Up to ${MAX_PHOTOS} photos per job`);
      return row;
    });
    const stored = await this.uploads.storePrivateImage(s.tenantId, `jobs/${j.id}`, file);
    await this.db.tx(async (tx) => {
      const row = await this.load(tx, id, true);
      if (row.photos.length >= MAX_PHOTOS) throw unprocessable('JOB_PHOTOS_FULL', `Up to ${MAX_PHOTOS} photos per job`);
      const photo = { key: stored.key, url: '', caption: caption ?? null, at: new Date().toISOString() };
      await tx.update(jobs).set({ photos: [...row.photos, photo] }).where(eq(jobs.id, id));
      await this.event(tx, row, 'photo', { type: 'staff', id: s.id }, caption ?? null);
    });
    return this.detail(id);
  }

  async photo(id: string, index: number) {
    const j = await this.db.tx((tx) => this.load(tx, id));
    const p = j.photos[index];
    if (!p) throw notFound('Photo', 'PHOTO_NOT_FOUND');
    const file = await this.uploads.readPrivate(p.key);
    if (!file) throw notFound('Photo', 'PHOTO_NOT_FOUND');
    return file;
  }

  async note(s: StaffPrincipal, id: string, body: string) {
    await this.db.tx(async (tx) => {
      const j = await this.load(tx, id);
      if (!can(s, 'jobs.manage') && j.assigneeId !== s.id) throw forbidden('Only the assigned technician or a manager can add notes', 'JOB_NOT_YOURS');
      await this.event(tx, j, 'note', { type: 'staff', id: s.id }, body);
    });
    return this.detail(id);
  }

  // ---------------------------------------------------------------- customer sign-off

  /** Texts the customer a 6-digit code to read out to the technician. */
  async sendCode(s: StaffPrincipal, id: string) {
    const { phone, code, j, isp } = await this.db.tx(async (tx) => {
      const row = await this.load(tx, id, true);
      this.assertWorker(s, row);
      if (!row.customerId) throw unprocessable('JOB_NO_CUSTOMER', 'This job has no customer to confirm it');
      if (row.status !== 'on_site') throw conflict('JOB_NOT_ON_SITE', 'Mark that you have arrived first');
      if (row.customerConfirmedAt) throw conflict('JOB_CONFIRMED', 'The customer already confirmed');
      const sentAt = row.confirmCodeExpiresAt ? row.confirmCodeExpiresAt.getTime() - CONFIRM_CODE_TTL_MS : 0;
      if (Date.now() - sentAt < CODE_RESEND_MS) throw conflict('JOB_CODE_RECENT', 'A code was just sent. Wait a minute before sending another.');
      const [c] = await tx.select({ phone: customers.phone }).from(customers).where(eq(customers.id, row.customerId));
      const value = newConfirmCode();
      await tx
        .update(jobs)
        .set({ confirmCodeHash: hashConfirmCode(row.id, value), confirmCodeExpiresAt: new Date(Date.now() + CONFIRM_CODE_TTL_MS), confirmAttempts: 0 })
        .where(eq(jobs.id, id));
      await this.event(tx, row, 'code_sent', { type: 'staff', id: s.id });
      return { phone: c?.phone, code: value, j: row, isp: await ispName(tx, row.tenantId) };
    });
    if (!phone) throw unprocessable('CUSTOMER_NO_PHONE', 'The customer has no phone number');
    await this.messaging.queueSms(phone, `${isp}: your technician finished ${jobRef(j.number)}. If you are happy, give them this code: ${code}. It works for 30 minutes.`, {
      tenantId: j.tenantId,
      messageClass: 'otp',
      relatedType: 'job',
      relatedId: j.id,
    });
    return { sent: true, expiresInMinutes: CONFIRM_CODE_TTL_MS / 60_000 };
  }

  /** Done: with the customer's code, their tap in the app, or a manager's written reason. */
  async complete(s: StaffPrincipal, id: string, b: { code?: string; notes?: string | null; skipSignOffReason?: string | null }) {
    const result = await this.db.tx(async (tx) => {
      const j = await this.load(tx, id, true);
      this.assertWorker(s, j);
      if (j.status === 'done') return { ok: true as const, done: null };
      if (!canMove(j.status, 'done')) throw conflict('JOB_NOT_ON_SITE', 'Mark that you have arrived before finishing the job');
      let confirmedVia = j.confirmedVia;
      let confirmedAt = j.customerConfirmedAt;
      if (needsCustomerSignOff(j.type, j.customerId) && !confirmedAt) {
        if (b.code) {
          if (!j.confirmCodeHash || !j.confirmCodeExpiresAt || j.confirmCodeExpiresAt < new Date()) throw unprocessable('JOB_CODE_EXPIRED', 'That code has expired. Send a new one.');
          if (j.confirmAttempts >= CONFIRM_MAX_ATTEMPTS) throw unprocessable('JOB_CODE_LOCKED', 'Too many wrong codes. Send a new one.');
          if (!confirmCodeMatches(j.id, b.code, j.confirmCodeHash)) {
            await tx.update(jobs).set({ confirmAttempts: j.confirmAttempts + 1 }).where(eq(jobs.id, id));
            return { ok: false as const, left: CONFIRM_MAX_ATTEMPTS - j.confirmAttempts - 1 };
          }
          confirmedVia = 'code';
          confirmedAt = new Date();
        } else if (b.skipSignOffReason && can(s, 'jobs.manage')) {
          await this.event(tx, j, 'note', { type: 'staff', id: s.id }, `Closed without customer sign-off: ${b.skipSignOffReason}`);
        } else {
          throw unprocessable('SIGN_OFF_REQUIRED', 'Get the customer’s code (or their confirmation in the app) first');
        }
      }
      const [done] = await tx
        .update(jobs)
        .set({ status: 'done', completedAt: new Date(), completionNotes: b.notes ?? null, customerConfirmedAt: confirmedAt, confirmedVia, confirmCodeHash: null, confirmCodeExpiresAt: null })
        .where(eq(jobs.id, id))
        .returning();
      if (confirmedVia === 'code' && !j.customerConfirmedAt) await this.event(tx, j, 'confirmed', { type: 'staff', id: s.id }, 'Customer gave the code');
      await this.event(tx, j, 'status', { type: 'staff', id: s.id }, b.notes ?? null, { from: j.status, to: 'done' });
      // Ask the customer how the visit went; the rating counts for the technician (team performance).
      if (j.customerId && j.type !== 'incident') {
        await tx
          .insert(feedbackRequests)
          .values({
            tenantId: j.tenantId,
            customerId: j.customerId,
            trigger: 'job_completed',
            subjectType: 'job',
            subjectId: j.id,
            prompt: `How was the ${JOB_NOUN[j.type]} visit today?`,
            expiresAt: new Date(Date.now() + 14 * 86_400_000),
          })
          .onConflictDoNothing();
      }
      await this.tell(tx, done, (l, sp) => l.onDone?.(sp, done, !!confirmedAt));
      return { ok: true as const, done };
    });
    // A wrong code is committed (attempt counted) and then refused.
    if (!result.ok) throw unprocessable('JOB_CODE_WRONG', `That code is not right. ${result.left} tries left.`);
    if (result.done) for (const l of this.listeners) l.afterDone?.(result.done);
    await this.audit.record({ action: 'job.completed', targetType: 'job', targetId: id, metadata: { skipSignOff: !!b.skipSignOffReason } });
    return this.detail(id);
  }

  // ---------------------------------------------------------------- customer side

  async forCustomer(customerId: string) {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({ j: jobs, tech: staffUsers.fullName })
        .from(jobs)
        .leftJoin(staffUsers, eq(staffUsers.id, jobs.assigneeId))
        .where(and(eq(jobs.customerId, customerId), or(inArray(jobs.status, [...OPEN_JOB_STATUSES]), gte(jobs.completedAt, sql`now() - interval '7 days'`))))
        .orderBy(desc(jobs.createdAt))
        .limit(10);
      return rows.map(({ j, tech }) => ({
        id: j.id,
        ref: jobRef(j.number),
        type: j.type,
        typeLabel: JOB_TYPE_LABEL[j.type],
        status: j.status,
        technician: j.assigneeId ? firstName(tech) : null,
        scheduledStart: j.scheduledStart?.toISOString() ?? null,
        scheduledEnd: j.scheduledEnd?.toISOString() ?? null,
        enRouteAt: j.enRouteAt?.toISOString() ?? null,
        arrivedAt: j.arrivedAt?.toISOString() ?? null,
        completedAt: j.completedAt?.toISOString() ?? null,
        canConfirm: j.status === 'on_site' && !j.customerConfirmedAt && needsCustomerSignOff(j.type, j.customerId),
        confirmedAt: j.customerConfirmedAt?.toISOString() ?? null,
      }));
    });
  }

  async confirmByCustomer(customerId: string, id: string) {
    await this.db.tx(async (tx) => {
      const [j] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, id), eq(jobs.customerId, customerId)))
        .for('update');
      if (!j) throw notFound('Job', 'JOB_NOT_FOUND');
      if (j.customerConfirmedAt) return;
      if (j.status !== 'on_site' && j.status !== 'done') throw conflict('JOB_NOT_ON_SITE', 'You can confirm once the technician is with you');
      await tx.update(jobs).set({ customerConfirmedAt: new Date(), confirmedVia: 'app' }).where(eq(jobs.id, id));
      await this.event(tx, j, 'confirmed', { type: 'customer', id: customerId }, 'Confirmed in the app');
    });
    return { confirmed: true };
  }

  // ---------------------------------------------------------------- outages

  /** A confirmed outage gets one field task for the on-call technician (idempotent). */
  async fromIncident(i: IncidentRow): Promise<string | null> {
    const created = await this.db.withTenant(i.tenantId, async (tx) => {
      const [existing] = await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.incidentId, i.id), eq(jobs.type, 'incident'), sql`${jobs.status} <> 'cancelled'`));
      if (existing) return null;
      const [who] = await this.incidentsSvc.onCallFor(tx, i);
      const priority: JobPriority = i.severity === 'critical' ? 'urgent' : i.severity === 'major' ? 'high' : 'normal';
      const [site] = i.siteId ? await tx.select({ name: sites.name }).from(sites).where(eq(sites.id, i.siteId)) : [];
      const [j] = await tx
        .insert(jobs)
        .values({
          tenantId: i.tenantId,
          number: await nextTenantNumber(tx, jobs, i.tenantId, 'job'),
          type: 'incident',
          status: who ? 'scheduled' : 'open',
          priority,
          title: `${incidentRef(i.number)}: ${i.title}`,
          siteId: i.siteId,
          nasId: i.nasIds[0] ?? null,
          incidentId: i.id,
          assigneeId: who?.id ?? null,
          address: site?.name ?? null,
          dueAt: defaultDue(priority),
          checklist: defaultChecklist('incident'),
        })
        .onConflictDoNothing()
        .returning();
      if (!j) return null;
      await this.event(tx, j, 'created', { type: 'system' }, `From ${incidentRef(i.number)}`, { incidentId: i.id });
      if (who) await this.event(tx, j, 'assigned', { type: 'system' }, null, { assigneeId: who.id });
      return j.id;
    });
    // The incident page already reached the on-call technician; no second SMS here.
    return created;
  }

  /**
   * Repair visit the support assistant requested for a verified subscriber's ticket (§9.3),
   * only after diagnostics ruled out an area outage and billing. One job per ticket; it goes to
   * the on-call technician of the router the customer last connected through, if there is one.
   */
  async fromAssistant(tenantId: string, input: { ticketId: string; customerId: string; title: string; description: string }) {
    const created = await this.db.withTenant(tenantId, async (tx) => {
      const [existing] = await tx
        .select({ id: jobs.id, number: jobs.number, assigneeId: jobs.assigneeId })
        .from(jobs)
        .where(and(eq(jobs.ticketId, input.ticketId), sql`${jobs.status} <> 'cancelled'`));
      if (existing) return { ...existing, fresh: false };
      const [c] = await tx.select({ address: customers.address }).from(customers).where(eq(customers.id, input.customerId));
      const [last] = await tx
        .select({ nasId: radiusSessions.nasId, siteId: nasDevices.siteId })
        .from(radiusSessions)
        .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
        .where(eq(radiusSessions.customerId, input.customerId))
        .orderBy(desc(radiusSessions.startedAt))
        .limit(1);
      const siteId = last?.siteId ?? null;
      const [who] = siteId ? await this.incidentsSvc.onCallFor(tx, { tenantId, siteId }) : [];
      const [j] = await tx
        .insert(jobs)
        .values({
          tenantId,
          number: await nextTenantNumber(tx, jobs, tenantId, 'job'),
          type: 'repair',
          status: who ? 'scheduled' : 'open',
          priority: 'high',
          title: input.title.slice(0, 200),
          description: input.description.slice(0, 4000),
          customerId: input.customerId,
          siteId,
          nasId: last?.nasId ?? null,
          ticketId: input.ticketId,
          assigneeId: who?.id ?? null,
          address: c?.address ?? null,
          dueAt: defaultDue('high'),
          checklist: defaultChecklist('repair'),
        })
        .returning();
      await this.event(tx, j, 'created', { type: 'system' }, 'Requested by the support assistant', { ticketId: input.ticketId });
      if (who) await this.event(tx, j, 'assigned', { type: 'system' }, null, { assigneeId: who.id });
      return { id: j.id, number: j.number, assigneeId: j.assigneeId, fresh: true };
    });
    if (created.fresh && created.assigneeId) await this.notifyAssignee(tenantId, created.id);
    const [tech] = created.assigneeId
      ? await this.db.withTenant(tenantId, (tx) => tx.select({ name: staffUsers.fullName }).from(staffUsers).where(eq(staffUsers.id, created.assigneeId!)))
      : [];
    return { id: created.id, ref: jobRef(created.number), technician: tech?.name ?? null };
  }

  private async incidentResolved(i: IncidentRow) {
    await this.db.withTenant(i.tenantId, async (tx) => {
      const open = await tx
        .select({ id: jobs.id, tenantId: jobs.tenantId })
        .from(jobs)
        .where(and(eq(jobs.incidentId, i.id), inArray(jobs.status, [...OPEN_JOB_STATUSES])));
      for (const j of open) await this.event(tx, j, 'note', { type: 'system' }, `${incidentRef(i.number)} resolved: routers are reporting again. Finish the checklist and close the job.`);
    });
  }

  // ---------------------------------------------------------------- reads

  async list(s: StaffPrincipal, q: PageQuery & { status?: 'open' | 'done' | 'cancelled' | 'all'; mine?: boolean; type?: JobType; assigneeId?: string; unassigned?: boolean; customerId?: string }) {
    if (!can(s, 'jobs.view') && !q.mine) throw forbidden('You can only see your own jobs', 'MISSING_PERMISSION');
    return this.db.tx(async (tx) => {
      const conds: SQL[] = [];
      const status = q.status ?? 'open';
      if (status === 'open') conds.push(inArray(jobs.status, [...OPEN_JOB_STATUSES]));
      else if (status !== 'all') conds.push(eq(jobs.status, status));
      if (q.mine) conds.push(eq(jobs.assigneeId, s.id));
      if (q.assigneeId) conds.push(eq(jobs.assigneeId, q.assigneeId));
      if (q.unassigned) conds.push(isNull(jobs.assigneeId));
      if (q.type) conds.push(eq(jobs.type, q.type));
      if (q.customerId) conds.push(eq(jobs.customerId, q.customerId));
      const where = conds.length ? and(...conds) : undefined;
      // Open work first by urgency then time; history newest first.
      const order =
        status === 'open'
          ? [sql`case ${jobs.priority} when 'urgent' then 0 when 'high' then 1 else 2 end`, sql`coalesce(${jobs.scheduledStart}, ${jobs.dueAt}) asc nulls last`]
          : [desc(jobs.updatedAt)];
      const [rows, [{ total }]] = await Promise.all([
        tx
          .select({ j: jobs, assignee: staffUsers.fullName, customer: customers.fullName, account: customers.accountNumber, site: sites.name })
          .from(jobs)
          .leftJoin(staffUsers, eq(staffUsers.id, jobs.assigneeId))
          .leftJoin(customers, eq(customers.id, jobs.customerId))
          .leftJoin(sites, eq(sites.id, jobs.siteId))
          .where(where)
          .orderBy(...order)
          .limit(q.limit)
          .offset(offsetOf(q)),
        tx.select({ total: sql<number>`count(*)::int` }).from(jobs).where(where),
      ]);
      const now = Date.now();
      return paged(
        rows.map(({ j, assignee, customer, account, site }) => ({
          id: j.id,
          ref: jobRef(j.number),
          type: j.type,
          status: j.status,
          priority: j.priority,
          title: j.title,
          address: j.address,
          customerName: customer,
          accountNumber: account,
          siteName: site,
          assigneeId: j.assigneeId,
          assigneeName: assignee,
          scheduledStart: j.scheduledStart?.toISOString() ?? null,
          scheduledEnd: j.scheduledEnd?.toISOString() ?? null,
          dueAt: j.dueAt?.toISOString() ?? null,
          overdue: !!j.dueAt && j.dueAt.getTime() < now && (OPEN_JOB_STATUSES as readonly string[]).includes(j.status),
          checklistDone: j.checklist.filter((c) => c.done).length,
          checklistTotal: j.checklist.length,
          updatedAt: j.updatedAt.toISOString(),
        })),
        total,
        q,
      );
    });
  }

  /** Technicians without jobs.view see only jobs assigned to them. */
  async assertCanSee(s: StaffPrincipal, id: string) {
    if (can(s, 'jobs.view') || can(s, 'jobs.manage')) return;
    const j = await this.db.tx((tx) => this.load(tx, id));
    if (j.assigneeId !== s.id) throw notFound('Job', 'JOB_NOT_FOUND');
  }

  async detail(id: string, viewer?: StaffPrincipal) {
    return this.db.tx(async (tx) => {
      const j = await this.load(tx, id);
      // The home's exact spot, for directions: "See home locations", or the technician on this open job.
      const seeHome =
        !!j.customerId && !!viewer && (seesHomes(viewer) || (j.assigneeId === viewer.id && OPEN_JOB_STATUSES.includes(j.status)));
      const [home] = seeHome
        ? await tx
            .select({ latitude: customers.latitude, longitude: customers.longitude, accuracyM: customers.locationAccuracyM, at: customers.locatedAt, requestedAt: customers.locationRequestedAt })
            .from(customers)
            .where(eq(customers.id, j.customerId!))
        : [];
      const [[assignee], [customer], [site], [inc], [ticket], [nas], events] = await Promise.all([
        j.assigneeId ? tx.select({ id: staffUsers.id, fullName: staffUsers.fullName, phone: staffUsers.phone }).from(staffUsers).where(eq(staffUsers.id, j.assigneeId)) : Promise.resolve([]),
        j.customerId
          ? tx.select({ id: customers.id, fullName: customers.fullName, phone: customers.phone, accountNumber: customers.accountNumber }).from(customers).where(eq(customers.id, j.customerId))
          : Promise.resolve([]),
        j.siteId ? tx.select({ id: sites.id, name: sites.name }).from(sites).where(eq(sites.id, j.siteId)) : Promise.resolve([]),
        j.incidentId ? tx.select({ id: incidents.id, number: incidents.number, status: incidents.status }).from(incidents).where(eq(incidents.id, j.incidentId)) : Promise.resolve([]),
        j.ticketId ? tx.select({ id: tickets.id, subject: tickets.subject, status: tickets.status }).from(tickets).where(eq(tickets.id, j.ticketId)) : Promise.resolve([]),
        j.nasId ? tx.select({ id: nasDevices.id, name: nasDevices.name }).from(nasDevices).where(eq(nasDevices.id, j.nasId)) : Promise.resolve([]),
        tx
          .select({ e: jobEvents, actor: staffUsers.fullName })
          .from(jobEvents)
          .leftJoin(staffUsers, and(eq(jobEvents.actorType, 'staff'), eq(staffUsers.id, jobEvents.actorId)))
          .where(eq(jobEvents.jobId, id))
          .orderBy(desc(jobEvents.createdAt))
          .limit(100),
      ]);
      return {
        id: j.id,
        ref: jobRef(j.number),
        type: j.type,
        typeLabel: JOB_TYPE_LABEL[j.type],
        status: j.status,
        priority: j.priority,
        title: j.title,
        description: j.description,
        address: j.address,
        home:
          home && home.latitude != null && home.longitude != null
            ? { latitude: home.latitude, longitude: home.longitude, accuracyM: home.accuracyM, at: home.at?.toISOString() ?? null }
            : null,
        /** Whether the viewer could see the home if it were saved (false: ask a manager or get assigned). */
        homeVisible: seeHome,
        homeRequestedAt: home?.requestedAt?.toISOString() ?? null,
        assignee: assignee ?? null,
        customer: customer ?? null,
        site: site ?? null,
        router: nas ?? null,
        incident: inc ? { id: inc.id, ref: incidentRef(inc.number), status: inc.status } : null,
        ticket: ticket ?? null,
        scheduledStart: j.scheduledStart?.toISOString() ?? null,
        scheduledEnd: j.scheduledEnd?.toISOString() ?? null,
        dueAt: j.dueAt?.toISOString() ?? null,
        checklist: j.checklist,
        materials: j.materials,
        photos: j.photos.map((p, index) => ({ index, caption: p.caption ?? null, at: p.at })),
        checkIn: j.checkIn,
        enRouteAt: j.enRouteAt?.toISOString() ?? null,
        arrivedAt: j.arrivedAt?.toISOString() ?? null,
        completedAt: j.completedAt?.toISOString() ?? null,
        cancelledAt: j.cancelledAt?.toISOString() ?? null,
        completionNotes: j.completionNotes,
        needsSignOff: needsCustomerSignOff(j.type, j.customerId),
        customerConfirmedAt: j.customerConfirmedAt?.toISOString() ?? null,
        confirmedVia: j.confirmedVia,
        codeSentAt: j.confirmCodeExpiresAt ? new Date(j.confirmCodeExpiresAt.getTime() - CONFIRM_CODE_TTL_MS).toISOString() : null,
        createdAt: j.createdAt.toISOString(),
        events: events.map(({ e, actor }) => ({
          id: e.id,
          type: e.type,
          actorType: e.actorType,
          actorName: e.actorType === 'system' ? 'NetPort' : e.actorType === 'customer' ? 'Customer' : actor,
          body: e.body,
          data: e.data,
          at: e.createdAt.toISOString(),
        })),
      };
    });
  }
}
