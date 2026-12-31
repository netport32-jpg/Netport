import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { DatabaseService } from '../database/database.service';
import { platformUsers, staffUsers, tenants, tenantSettings, whatsNewSeen } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { tenantUrl } from '../tenancy/portal-url';
import { isNew, releasesFor } from './releases';

const DIGEST_HOUR = 9;
type Reader = StaffPrincipal | PlatformOwnerPrincipal;

/** Release notes in the product, and an opt-in monthly email with the same notes. */
@Injectable()
export class WhatsNewService {
  private readonly logger = new Logger(WhatsNewService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
  ) {}

  private async seenAt(p: Reader): Promise<Date> {
    return this.db.asSystem(async (tx) => {
      const [s] = await tx.select({ at: whatsNewSeen.seenAt }).from(whatsNewSeen).where(and(eq(whatsNewSeen.principalType, p.type), eq(whatsNewSeen.principalId, p.id)));
      if (s) return s.at;
      // Someone who just joined has nothing to catch up on.
      const users = p.type === 'staff' ? staffUsers : platformUsers;
      const [u] = await tx.select({ at: users.createdAt }).from(users).where(eq(users.id, p.id));
      return u?.at ?? new Date();
    });
  }

  async list(p: Reader) {
    const seen = await this.seenAt(p);
    const notes = releasesFor(p.type === 'staff' ? 'isp' : 'platform').map((n) => ({ id: n.id, date: n.date, title: n.title, impact: n.impact ?? null, items: n.items, isNew: isNew(n, seen) }));
    const digest =
      p.type === 'staff' && p.permissions.has('settings.manage')
        ? ((await this.db.withTenant(p.tenantId, (tx) => tx.select({ on: tenantSettings.whatsNewDigest }).from(tenantSettings).where(eq(tenantSettings.tenantId, p.tenantId))))[0]?.on ?? false)
        : null;
    return { notes, unread: notes.filter((n) => n.isNew).length, digest };
  }

  async markSeen(p: Reader) {
    const now = new Date();
    await this.db.asSystem((tx) =>
      tx
        .insert(whatsNewSeen)
        .values({ principalType: p.type, principalId: p.id, seenAt: now })
        .onConflictDoUpdate({ target: [whatsNewSeen.principalType, whatsNewSeen.principalId], set: { seenAt: now } }),
    );
    return { success: true };
  }

  async setDigest(tenantId: string, enabled: boolean) {
    await this.db.withTenant(tenantId, (tx) => tx.update(tenantSettings).set({ whatsNewDigest: enabled }).where(eq(tenantSettings.tenantId, tenantId)));
    return { digest: enabled };
  }

  /** First days of the month from 09:00 Nairobi: last month's notes, once per ISP, only if there are any. */
  async sendDigests(now = new Date()): Promise<number> {
    const local = new Date(now.getTime() + 3 * 3_600_000);
    if (local.getUTCDate() > 3 || local.getUTCHours() < DIGEST_HOUR) return 0;
    const month = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const monthOf = (iso: string) => new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 7);
    const notes = releasesFor('isp').filter((n) => monthOf(n.date) === month);
    if (!notes.length) return 0;
    const due = await this.db.asSystem(async (tx) => {
      // Marked before sending: a missed digest is better than two.
      const claimed = await tx
        .update(tenantSettings)
        .set({ whatsNewDigestSent: month })
        .where(and(eq(tenantSettings.whatsNewDigest, true), or(isNull(tenantSettings.whatsNewDigestSent), sql`${tenantSettings.whatsNewDigestSent} < ${month}`)))
        .returning({ id: tenantSettings.tenantId });
      if (!claimed.length) return [];
      return tx
        .select({ id: tenants.id, slug: tenants.slug, ownerName: tenants.ownerName, ownerEmail: tenants.ownerEmail })
        .from(tenants)
        .where(and(inArray(tenants.id, claimed.map((c) => c.id)), inArray(tenants.status, ['trial', 'active', 'past_due']), isNull(tenants.deletedAt)));
    });
    for (const t of due) {
      const body = notes.map((n) => `${n.title}\n${n.items.map((i) => `  - ${i.text}`).join('\n')}`).join('\n\n');
      await this.messaging
        .queueEmail(
          {
            to: t.ownerEmail,
            subject: "What's new in NetPort",
            text: `Hello ${t.ownerName},\n\nHere is what changed last month:\n\n${body}\n\nOpen NetPort: ${tenantUrl(t.slug, '/admin/whats-new')}\n\nYou can turn this email off on the same page.`,
          },
          `whats-new:${t.id}:${month}`,
          { tenantId: t.id, messageClass: 'other', brand: 'netport' },
        )
        .catch((err: Error) => this.logger.warn({ tenantId: t.id, err: err.message }, "What's new email failed"));
    }
    return due.length;
  }
}
