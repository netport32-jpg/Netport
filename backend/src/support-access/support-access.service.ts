import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { signAccessToken } from '../auth/tokens';
import type { SessionPayload } from '../auth/session.service';
import { currentStore } from '../common/context';
import { hashToken, randomToken } from '../common/crypto';
import { conflict, forbidden, notFound } from '../common/errors';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { platformUsers, sessions, supportAccessGrants, tenants, type SupportAccessLevel } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { tenantUrl } from '../tenancy/portal-url';
import { supportPermissions } from './support-access.rules';

type Grant = typeof supportAccessGrants.$inferSelect;
const HOUR = 3_600_000;

export function toGrantDto(g: Grant, extra: { requestedBy?: string | null; tenantName?: string } = {}) {
  const live = g.status === 'active' && !!g.expiresAt && g.expiresAt > new Date();
  return {
    id: g.id,
    tenantId: g.tenantId,
    tenantName: extra.tenantName,
    kind: g.kind,
    level: g.level,
    reason: g.reason,
    /** An active grant past its time reads as ended: expiry needs no job. */
    status: g.status === 'active' && !live ? ('ended' as const) : g.status,
    requestedBy: extra.requestedBy ?? null,
    decidedBy: g.decidedByName,
    startsAt: g.startsAt?.toISOString() ?? null,
    expiresAt: g.expiresAt?.toISOString() ?? null,
    endedAt: g.endedAt?.toISOString() ?? (g.status === 'active' && !live ? (g.expiresAt?.toISOString() ?? null) : null),
    endedBy: g.endedBy,
    usedAt: g.firstUsedAt?.toISOString() ?? null,
    createdAt: g.createdAt.toISOString(),
  };
}

@Injectable()
export class SupportAccessService {
  private readonly logger = new Logger(SupportAccessService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
  ) {}

  // ---------------------------------------------------------------- shared

  async list(tenantId?: string) {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ g: supportAccessGrants, by: platformUsers.fullName, tenantName: tenants.name })
        .from(supportAccessGrants)
        .innerJoin(tenants, eq(tenants.id, supportAccessGrants.tenantId))
        .leftJoin(platformUsers, eq(platformUsers.id, supportAccessGrants.requestedById))
        .where(tenantId ? eq(supportAccessGrants.tenantId, tenantId) : undefined)
        .orderBy(desc(supportAccessGrants.createdAt))
        .limit(100),
    );
    return rows.map((r) => toGrantDto(r.g, { requestedBy: r.by, tenantName: r.tenantName }));
  }

  /** What every staff member sees in the banner: is NetPort able to look right now? */
  async active(tenantId: string) {
    const [g] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(supportAccessGrants)
        .where(and(eq(supportAccessGrants.tenantId, tenantId), eq(supportAccessGrants.status, 'active'), gt(supportAccessGrants.expiresAt, new Date())))
        .orderBy(desc(supportAccessGrants.expiresAt))
        .limit(1),
    );
    const [p] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ n: sql<number>`count(*)::int` })
        .from(supportAccessGrants)
        .where(and(eq(supportAccessGrants.tenantId, tenantId), eq(supportAccessGrants.status, 'requested'))),
    );
    return { active: g ? toGrantDto(g) : null, pendingRequests: p.n };
  }

  private async end(where: ReturnType<typeof and>, by: string, status: 'ended' | 'declined' = 'ended'): Promise<Grant> {
    const now = new Date();
    return this.db.asSystem(async (tx) => {
      const [g] = await tx.update(supportAccessGrants).set({ status, endedAt: now, endedBy: by }).where(where).returning();
      if (!g) throw conflict('SUPPORT_ACCESS_CLOSED', 'This support access is already closed');
      await tx.update(sessions).set({ revokedAt: now, revokedReason: 'support_access_ended' }).where(and(eq(sessions.supportGrantId, g.id), isNull(sessions.revokedAt)));
      return g;
    });
  }

  // ---------------------------------------------------------------- ISP side (owner decides)

  private assertOwner(s: StaffPrincipal) {
    if (!s.isOwner) throw forbidden('Only the workspace owner can open or approve NetPort support access', 'OWNER_ONLY');
  }

  async grant(s: StaffPrincipal, input: { hours: number; level: SupportAccessLevel; reason?: string }) {
    this.assertOwner(s);
    const now = new Date();
    const [g] = await this.db.withTenant(s.tenantId, (tx) =>
      tx
        .insert(supportAccessGrants)
        .values({
          tenantId: s.tenantId,
          status: 'active',
          level: input.level,
          reason: input.reason || 'Opened by the owner',
          decidedByStaffId: s.id,
          decidedByName: s.name,
          startsAt: now,
          expiresAt: new Date(now.getTime() + input.hours * HOUR),
        })
        .returning(),
    );
    return toGrantDto(g);
  }

  async approve(s: StaffPrincipal, id: string, input: { hours: number; level: SupportAccessLevel }) {
    this.assertOwner(s);
    const now = new Date();
    const [g] = await this.db.withTenant(s.tenantId, (tx) =>
      tx
        .update(supportAccessGrants)
        .set({ status: 'active', level: input.level, decidedByStaffId: s.id, decidedByName: s.name, startsAt: now, expiresAt: new Date(now.getTime() + input.hours * HOUR) })
        .where(and(eq(supportAccessGrants.id, id), eq(supportAccessGrants.status, 'requested')))
        .returning(),
    );
    if (!g) throw conflict('SUPPORT_ACCESS_CLOSED', 'This request was already answered');
    if (g.requestedById) await this.tellRequester(g, `${s.name} approved your access request`);
    return toGrantDto(g);
  }

  async decline(s: StaffPrincipal, id: string) {
    this.assertOwner(s);
    const g = await this.end(and(eq(supportAccessGrants.id, id), eq(supportAccessGrants.tenantId, s.tenantId), eq(supportAccessGrants.status, 'requested')), s.name, 'declined');
    if (g.requestedById) await this.tellRequester(g, `${s.name} declined your access request`);
    return toGrantDto(g);
  }

  /** Anyone who manages settings can pull the plug, including on incident access. */
  async endByIsp(s: StaffPrincipal, id: string) {
    return toGrantDto(await this.end(and(eq(supportAccessGrants.id, id), eq(supportAccessGrants.tenantId, s.tenantId), eq(supportAccessGrants.status, 'active')), s.name));
  }

  // ---------------------------------------------------------------- NetPort side

  private async tenant(id: string) {
    const [t] = await this.db.asSystem((tx) => tx.select().from(tenants).where(and(eq(tenants.id, id), isNull(tenants.deletedAt))));
    if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    return t;
  }

  async request(o: PlatformOwnerPrincipal, input: { tenantId: string; reason: string; level: SupportAccessLevel }) {
    const t = await this.tenant(input.tenantId);
    const g = await this.db.asSystem(async (tx) => {
      const [open] = await tx
        .select({ id: supportAccessGrants.id })
        .from(supportAccessGrants)
        .where(and(eq(supportAccessGrants.tenantId, t.id), eq(supportAccessGrants.requestedById, o.id), eq(supportAccessGrants.status, 'requested')));
      if (open) throw conflict('SUPPORT_REQUEST_OPEN', 'You already asked; they have not answered yet');
      const [row] = await tx.insert(supportAccessGrants).values({ tenantId: t.id, status: 'requested', level: input.level, reason: input.reason, requestedById: o.id }).returning();
      return row;
    });
    await this.record(g, 'support_access.request', { reason: g.reason, level: g.level });
    await this.mailIsp(t, `request:${g.id}`, 'NetPort support asks to look at your console', [
      `${o.name} from NetPort support is asking for temporary access to your NetPort console.`,
      `Reason: ${g.reason}`,
      'Nothing is shared until you approve. You choose for how long, and can end it at any time.',
    ]);
    return toGrantDto(g, { requestedBy: o.name, tenantName: t.name });
  }

  /** The logged exception: something is broken for customers and the owner can't be reached. */
  async openForIncident(o: PlatformOwnerPrincipal, input: { tenantId: string; reason: string; level: SupportAccessLevel }) {
    const t = await this.tenant(input.tenantId);
    const now = new Date();
    const [g] = await this.db.asSystem((tx) =>
      tx
        .insert(supportAccessGrants)
        .values({ tenantId: t.id, kind: 'incident', status: 'active', level: input.level, reason: input.reason, requestedById: o.id, decidedByName: `${o.name} (NetPort)`, startsAt: now, expiresAt: new Date(now.getTime() + 2 * HOUR) })
        .returning(),
    );
    await this.record(g, 'support_access.incident_open', { reason: g.reason, level: g.level, expiresAt: g.expiresAt!.toISOString() });
    await this.mailIsp(t, `incident:${g.id}`, 'NetPort support opened your console for an incident', [
      `${o.name} from NetPort support opened your console without waiting for approval because of an incident.`,
      `Reason: ${g.reason}`,
      'Access ends by itself after 2 hours. You can end it now, and everything they look at is in your audit log.',
    ]);
    return toGrantDto(g, { requestedBy: o.name, tenantName: t.name });
  }

  async endByPlatform(o: PlatformOwnerPrincipal, id: string) {
    const g = await this.end(and(eq(supportAccessGrants.id, id), inArray(supportAccessGrants.status, ['active', 'requested'])), `${o.name} (NetPort)`);
    await this.record(g, 'support_access.end', {});
    return toGrantDto(g);
  }

  /**
   * A session inside the ISP console. There is no refresh token: it lives in the browser tab's
   * memory, and the grant is re-checked on every request, so ending it takes effect at once.
   */
  async openSession(o: PlatformOwnerPrincipal, grantId: string): Promise<SessionPayload> {
    const now = new Date();
    const store = currentStore();
    const { g, t, sid } = await this.db.asSystem(async (tx) => {
      const [row] = await tx.select({ g: supportAccessGrants, t: tenants }).from(supportAccessGrants).innerJoin(tenants, eq(tenants.id, supportAccessGrants.tenantId)).where(eq(supportAccessGrants.id, grantId));
      if (!row) throw notFound('Support access', 'SUPPORT_ACCESS_NOT_FOUND');
      if (row.g.status !== 'active' || !row.g.expiresAt || row.g.expiresAt <= now) throw conflict('SUPPORT_ACCESS_CLOSED', 'This access has ended. Ask the ISP again.');
      const [s] = await tx
        .insert(sessions)
        .values({
          principalType: 'staff',
          principalId: o.id,
          tenantId: row.g.tenantId,
          familyId: randomUUID(),
          tokenHash: hashToken(randomToken(32)),
          expiresAt: row.g.expiresAt,
          supportGrantId: row.g.id,
          userAgent: store?.userAgent?.slice(0, 255) ?? null,
          ip: store?.ip ?? null,
          authMethods: ['support'],
        })
        .returning({ id: sessions.id });
      await tx.update(supportAccessGrants).set({ firstUsedAt: sql`coalesce(${supportAccessGrants.firstUsedAt}, now())` }).where(eq(supportAccessGrants.id, row.g.id));
      return { ...row, sid: s.id };
    });
    await this.record(g, 'support_access.enter', { level: g.level });
    const ttl = Math.max(1, Math.floor((g.expiresAt!.getTime() - now.getTime()) / 1000));
    const token = signAccessToken({ sub: o.id, typ: 'staff', tid: g.tenantId, sid }, ttl);
    return {
      accessToken: token.token,
      expiresAt: token.expiresAt.toISOString(),
      role: 'staff',
      user: { id: o.id, ispId: t.id, fullName: `${o.name} (NetPort support)`, email: o.email, phone: '', accountNumber: '', status: 'active', createdAt: now.toISOString() },
      tenant: { id: t.id, slug: t.slug, name: t.name, status: t.status },
      permissions: [...supportPermissions(g.level)].sort(),
      staffRoles: [],
      support: { grantId: g.id, level: g.level, expiresAt: g.expiresAt!.toISOString() },
    };
  }

  async leave(s: StaffPrincipal) {
    if (!s.support) return { success: true };
    await this.db.asSystem((tx) => tx.update(sessions).set({ revokedAt: new Date(), revokedReason: 'support_left' }).where(eq(sessions.id, s.sessionId)));
    await this.audit.record({ action: 'support_access.leave', targetType: 'support_access', targetId: s.support.grantId });
    return { success: true };
  }

  // ---------------------------------------------------------------- helpers

  /** Platform actions on a grant belong in the ISP's own audit log. */
  private record(g: Grant, action: string, metadata: Record<string, unknown>) {
    return this.audit.record({ tenantId: g.tenantId, scope: 'tenant', action, targetType: 'support_access', targetId: g.id, metadata });
  }

  private async mailIsp(t: typeof tenants.$inferSelect, key: string, subject: string, lines: string[]) {
    if (!t.ownerEmail) return;
    await this.messaging
      .queueEmail({ to: t.ownerEmail, subject, text: [`Hello ${t.ownerName},`, ...lines, `Review: ${tenantUrl(t.slug, '/admin/security')}`].join('\n\n') }, `support-${key}`, { tenantId: t.id, messageClass: 'staff', brand: 'netport' })
      .catch((err: Error) => this.logger.warn({ tenantId: t.id, err: err.message }, 'Support access email failed'));
  }

  private async tellRequester(g: Grant, subject: string) {
    const [u] = await this.db.asSystem((tx) => tx.select({ email: platformUsers.email }).from(platformUsers).where(eq(platformUsers.id, g.requestedById!)));
    if (!u) return;
    await this.messaging
      .queueEmail({ to: u.email, subject, text: `${subject}.\n\nReason you gave: ${g.reason}\n\n${env.PUBLIC_APP_URL}/platform/tenants/${g.tenantId}` }, `support-answer:${g.id}:${g.status}`)
      .catch((err: Error) => this.logger.warn({ err: err.message }, 'Support answer email failed'));
  }
}
