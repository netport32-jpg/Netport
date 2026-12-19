import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  DEFAULT_NOTIFICATION_PREFS,
  messageTemplates,
  referralPrograms,
  staffRoleAssignments,
  staffRolePermissions,
  staffRoles,
  staffUsers,
  tenantBranding,
  tenantMessageBalances,
  tenantSettings,
  tenants,
  ticketCategories,
  ticketTemplates,
  type TenantPlanTier,
} from '../database/schema';
import { PRESET_ROLES } from '../common/permissions';
import { conflict } from '../common/errors';
import { DEFAULT_MESSAGE_TEMPLATES } from '../messaging/default-message-templates';
import { DEFAULT_TICKET_CATEGORIES } from '../tickets/default-templates';
import { RESERVED_SUBDOMAINS } from './tenant-resolver.service';

export interface ProvisionInput {
  name: string;
  slug: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  country?: string;
  planTier?: TenantPlanTier;
  /** Self-signup sets a password (email verification still required); platform-created tenants invite the owner. */
  ownerPasswordHash?: string;
}

export interface ProvisionResult {
  tenantId: string;
  ownerStaffId: string;
  slug: string;
}

export function accountPrefixFor(slug: string): string {
  const letters = slug.replace(/[^a-z]/g, '').toUpperCase();
  return (letters.slice(0, 3) || 'NP').padEnd(2, 'X');
}

/**
 * Creates a tenant with everything it needs to operate: branding, settings, the five
 * preset roles, the owner as Super Admin, default ticket categories/templates and an
 * inactive referral program. Plans are intentionally empty.
 */
@Injectable()
export class ProvisioningService {
  constructor(private readonly db: DatabaseService) {}

  async isSlugAvailable(slug: string): Promise<boolean> {
    if (RESERVED_SUBDOMAINS.has(slug)) return false;
    const rows = await this.db.asSystem((tx) => tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug)).limit(1));
    return rows.length === 0;
  }

  async provision(input: ProvisionInput): Promise<ProvisionResult> {
    if (!(await this.isSlugAvailable(input.slug))) throw conflict('SLUG_TAKEN', 'That workspace address is already taken');
    return this.db.asSystem(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({
          slug: input.slug,
          name: input.name,
          status: 'trial',
          planTier: input.planTier ?? 'starter',
          country: input.country ?? 'KE',
          ownerName: input.ownerName,
          ownerEmail: input.ownerEmail,
          ownerPhone: input.ownerPhone,
          trialEndsAt: new Date(Date.now() + env.TRIAL_DAYS * 86_400_000),
        })
        .returning({ id: tenants.id });
      const tenantId = tenant.id;

      await tx.insert(tenantBranding).values({
        tenantId,
        appName: input.name,
        supportPhone: input.ownerPhone,
        supportEmail: input.ownerEmail,
      });
      await tx.insert(tenantSettings).values({
        tenantId,
        accountPrefix: accountPrefixFor(input.slug),
        notificationPrefs: DEFAULT_NOTIFICATION_PREFS,
      });
      await tx.insert(tenantMessageBalances).values({ tenantId, balanceSegments: 0 });

      const roleIds = await this.createPresetRoles(tx, tenantId);

      const [owner] = await tx
        .insert(staffUsers)
        .values({
          tenantId,
          email: input.ownerEmail,
          fullName: input.ownerName,
          phone: input.ownerPhone,
          department: 'Management',
          isOwner: true,
          passwordHash: input.ownerPasswordHash ?? null,
          status: input.ownerPasswordHash ? 'active' : 'invited',
        })
        .returning({ id: staffUsers.id });
      await tx.insert(staffRoleAssignments).values({ tenantId, staffId: owner.id, roleId: roleIds.super_admin });

      await this.createTicketCatalogue(tx, tenantId);
      await tx.insert(referralPrograms).values({ tenantId, isActive: false });
      await tx.insert(messageTemplates).values(
        DEFAULT_MESSAGE_TEMPLATES.map((t) => ({
          tenantId,
          eventKey: t.eventKey,
          channel: t.channel,
          body: t.body,
        })),
      );

      return { tenantId, ownerStaffId: owner.id, slug: input.slug };
    });
  }

  private async createPresetRoles(tx: Tx, tenantId: string): Promise<Record<string, string>> {
    const ids: Record<string, string> = {};
    for (const preset of PRESET_ROLES) {
      const [role] = await tx
        .insert(staffRoles)
        .values({
          tenantId,
          name: preset.name,
          slug: preset.slug,
          description: preset.description,
          isPreset: true,
          parentPresetSlug: preset.slug,
          limits: preset.limits ?? {},
        })
        .returning({ id: staffRoles.id });
      ids[preset.slug] = role.id;
      await tx
        .insert(staffRolePermissions)
        .values(preset.permissions.map((code) => ({ tenantId, roleId: role.id, permissionCode: code })));
    }
    return ids;
  }

  private async createTicketCatalogue(tx: Tx, tenantId: string): Promise<void> {
    let order = 0;
    for (const c of DEFAULT_TICKET_CATEGORIES) {
      const [cat] = await tx
        .insert(ticketCategories)
        .values({
          tenantId,
          slug: c.slug,
          name: c.name,
          description: c.description,
          icon: c.icon,
          defaultPriority: c.defaultPriority,
          slaHours: c.slaHours,
          sortOrder: order++,
        })
        .returning({ id: ticketCategories.id });
      await tx.insert(ticketTemplates).values({
        tenantId,
        categoryId: cat.id,
        subjectTemplate: c.subjectTemplate,
        instructions: c.instructions,
        fields: c.fields,
      });
    }
  }
}
