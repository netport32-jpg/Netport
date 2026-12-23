import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { platformFeedback, staffUsers, tenants, type PlatformFeedbackKind, type PlatformFeedbackStatus } from '../database/schema';
import { notFound } from '../common/errors';
import { MessagingService } from '../messaging/messaging.service';
import { env } from '../config/env';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';

export interface FeedbackInput {
  kind: PlatformFeedbackKind;
  area: string;
  title: string;
  body: string;
  page?: string | null;
}

const STATUS_WORDS: Record<PlatformFeedbackStatus, string> = {
  new: 'received',
  planned: 'planned',
  in_progress: 'being built',
  done: 'done',
  declined: 'not planned',
};

type Row = typeof platformFeedback.$inferSelect;
const dto = (r: Row, tenantName?: string) => ({
  id: r.id,
  tenantId: r.tenantId,
  tenantName: tenantName ?? null,
  staffName: r.staffName,
  kind: r.kind,
  area: r.area,
  title: r.title,
  body: r.body,
  page: r.page,
  status: r.status,
  reply: r.reply,
  repliedAt: r.repliedAt?.toISOString() ?? null,
  repliedByName: r.repliedByName,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/** Ideas, problems and praise from ISPs to NetPort, and NetPort's answers. */
@Injectable()
export class NetportFeedbackService {
  private readonly logger = new Logger(NetportFeedbackService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
  ) {}

  async create(s: StaffPrincipal, input: FeedbackInput) {
    const [row] = await this.db.withTenant(s.tenantId, (tx) =>
      tx
        .insert(platformFeedback)
        .values({ tenantId: s.tenantId, staffId: s.id, staffName: s.name, kind: input.kind, area: input.area, title: input.title, body: input.body, page: input.page ?? null })
        .returning(),
    );
    return dto(row);
  }

  async listOwn(tenantId: string) {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.select().from(platformFeedback).where(eq(platformFeedback.tenantId, tenantId)).orderBy(desc(platformFeedback.createdAt)).limit(200),
    );
    return rows.map((r) => dto(r));
  }

  async listAll(q: { status?: PlatformFeedbackStatus; kind?: PlatformFeedbackKind }) {
    const where: SQL[] = [];
    if (q.status) where.push(eq(platformFeedback.status, q.status));
    if (q.kind) where.push(eq(platformFeedback.kind, q.kind));
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ f: platformFeedback, tenantName: tenants.name })
        .from(platformFeedback)
        .innerJoin(tenants, eq(tenants.id, platformFeedback.tenantId))
        .where(where.length ? and(...where) : undefined)
        .orderBy(desc(platformFeedback.createdAt))
        .limit(500),
    );
    const counts = await this.db.asSystem((tx) =>
      tx.select({ status: platformFeedback.status, n: sql<number>`count(*)::int` }).from(platformFeedback).groupBy(platformFeedback.status),
    );
    return { data: rows.map((r) => dto(r.f, r.tenantName)), counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) as Partial<Record<PlatformFeedbackStatus, number>> };
  }

  /** NetPort answers or moves it along; the person who wrote it gets an email. */
  async respond(o: PlatformOwnerPrincipal, id: string, patch: { status?: PlatformFeedbackStatus; reply?: string | null }) {
    const updated = await this.db.asSystem(async (tx) => {
      const [cur] = await tx.select().from(platformFeedback).where(eq(platformFeedback.id, id)).limit(1);
      if (!cur) throw notFound('Feedback', 'FEEDBACK_NOT_FOUND');
      const replyChanged = patch.reply !== undefined && (patch.reply ?? null) !== cur.reply;
      const [row] = await tx
        .update(platformFeedback)
        .set({
          ...(patch.status ? { status: patch.status } : {}),
          ...(replyChanged ? { reply: patch.reply || null, repliedAt: new Date(), repliedByName: o.name } : {}),
          updatedAt: new Date(),
        })
        .where(eq(platformFeedback.id, id))
        .returning();
      const [who] = cur.staffId ? await tx.select({ email: staffUsers.email }).from(staffUsers).where(eq(staffUsers.id, cur.staffId)).limit(1) : [];
      return { row, email: who?.email ?? null, statusChanged: !!patch.status && patch.status !== cur.status, replyChanged };
    });
    if (updated.email && (updated.statusChanged || updated.replyChanged)) {
      const r = updated.row;
      await this.messaging
        .queueEmail(
          {
            to: updated.email,
            subject: `NetPort: your ${r.kind === 'problem' ? 'report' : 'idea'} "${r.title}" is ${STATUS_WORDS[r.status]}`,
            text: [
              `Hello ${r.staffName},`,
              '',
              `Your ${r.kind === 'problem' ? 'report' : 'idea'} "${r.title}" is now ${STATUS_WORDS[r.status]}.`,
              ...(r.reply ? ['', `${r.repliedByName ?? 'NetPort'} wrote:`, r.reply] : []),
              '',
              `See all your ideas and reports: ${env.PUBLIC_APP_URL}/admin/feedback-to-netport`,
            ].join('\n'),
          },
          `feedback:${r.id}:${r.updatedAt.getTime()}`,
        )
        .catch((err: Error) => this.logger.warn({ id, err: err.message }, 'Feedback reply email failed'));
    }
    return dto(updated.row);
  }
}
