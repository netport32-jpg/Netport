import { EntitlementsService } from '../entitlements/entitlements.service';
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { conflict, isUniqueViolation, notFound } from '../common/errors';
import { zBody } from '../common/zod.pipe';
import { DatabaseService, type Tx } from '../database/database.service';
import { nasDevices, portalThemeAssignments, portalThemes, sites } from '../database/schema';
import { portalThemeSchema, TEMPLATES, withAllBlocks } from './portal-theme';

const createBody = z.object({ name: z.string().trim().min(2).max(40), theme: portalThemeSchema, isDefault: z.boolean().optional() }).strict();
const patchBody = z.object({ name: z.string().trim().min(2).max(40).optional(), theme: portalThemeSchema.optional() }).strict();
const assignBody = z.object({ scope: z.enum(['site', 'nas']), targetId: z.uuid(), themeId: z.uuid().nullable() }).strict();

const toDto = (t: typeof portalThemes.$inferSelect) => ({ id: t.id, name: t.name, theme: withAllBlocks(t.theme), isDefault: t.isDefault, updatedAt: t.updatedAt.toISOString() });

/** Portal designs (§30.1): templates to start from, saved themes, and where each is used. */
@Controller('portal-themes')
export class PortalThemesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
  ) {}

  @RequirePermissions('settings.manage')
  @Get()
  async list() {
    return this.db.tx(async (tx) => ({
      templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, label: t.label, description: t.description, theme: t.theme })),
      themes: (await tx.select().from(portalThemes).orderBy(asc(portalThemes.name))).map(toDto),
      assignments: await tx.select({ id: portalThemeAssignments.id, themeId: portalThemeAssignments.themeId, scope: portalThemeAssignments.scope, targetId: portalThemeAssignments.targetId }).from(portalThemeAssignments),
      // Where a theme can be used: every site, and the routers that run a hotspot.
      sites: await tx.select({ id: sites.id, name: sites.name }).from(sites).orderBy(asc(sites.name)),
      routers: await tx
        .select({ id: nasDevices.id, name: nasDevices.name, siteId: nasDevices.siteId })
        .from(nasDevices)
        .where(inArray(nasDevices.role, ['hotspot', 'both']))
        .orderBy(asc(nasDevices.name)),
    }));
  }

  @RequirePermissions('settings.manage')
  @Audit('portal_theme.create', 'portal_theme')
  @Post()
  async create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createBody)) b: z.infer<typeof createBody>) {
    if (!b.theme.showPoweredBy) await this.entitlements.assertFeature(s.tenantId, 'white_label');
    return this.write(async (tx) => {
      // The first theme becomes the default, so a new ISP's portal changes the moment they save.
      const [any] = await tx.select({ id: portalThemes.id }).from(portalThemes).limit(1);
      const isDefault = b.isDefault ?? !any;
      if (isDefault) await tx.update(portalThemes).set({ isDefault: false }).where(eq(portalThemes.isDefault, true));
      const [t] = await tx.insert(portalThemes).values({ tenantId: s.tenantId, name: b.name, theme: b.theme, isDefault }).returning();
      return toDto(t);
    });
  }

  @RequirePermissions('settings.manage')
  @Audit('portal_theme.update', 'portal_theme')
  @Patch(':id')
  async update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(patchBody)) b: z.infer<typeof patchBody>) {
    return this.write(async (tx) => {
      if (b.theme && !b.theme.showPoweredBy) {
        // Only hiding it is a paid feature: a theme that already hides it stays editable.
        const [cur] = await tx.select({ theme: portalThemes.theme }).from(portalThemes).where(eq(portalThemes.id, id));
        if (cur?.theme.showPoweredBy) await this.entitlements.assertFeature(s.tenantId, 'white_label');
      }
      const [t] = await tx.update(portalThemes).set(b).where(eq(portalThemes.id, id)).returning();
      if (!t) throw notFound('Theme', 'THEME_NOT_FOUND');
      return toDto(t);
    });
  }

  @RequirePermissions('settings.manage')
  @Audit('portal_theme.set_default', 'portal_theme')
  @Post(':id/default')
  async makeDefault(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(async (tx) => {
      const [t] = await tx.select({ id: portalThemes.id }).from(portalThemes).where(eq(portalThemes.id, id));
      if (!t) throw notFound('Theme', 'THEME_NOT_FOUND');
      await tx.update(portalThemes).set({ isDefault: false }).where(and(eq(portalThemes.isDefault, true), ne(portalThemes.id, id)));
      const [u] = await tx.update(portalThemes).set({ isDefault: true }).where(eq(portalThemes.id, id)).returning();
      return toDto(u);
    });
  }

  @RequirePermissions('settings.manage')
  @Audit('portal_theme.delete', 'portal_theme')
  @Delete(':id')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(async (tx) => {
      const [t] = await tx.delete(portalThemes).where(eq(portalThemes.id, id)).returning({ id: portalThemes.id });
      if (!t) throw notFound('Theme', 'THEME_NOT_FOUND');
      return { removed: true };
    });
  }

  /** Use a theme for one site or router (themeId null = inherit again). */
  @RequirePermissions('settings.manage')
  @Audit('portal_theme.assign', 'portal_theme')
  @Put('assignments')
  async assign(@CurrentStaff() s: StaffPrincipal, @Body(zBody(assignBody)) b: z.infer<typeof assignBody>) {
    return this.db.tx(async (tx) => {
      const table = b.scope === 'site' ? sites : nasDevices;
      const [target] = await tx.select({ id: table.id }).from(table).where(eq(table.id, b.targetId));
      if (!target) throw notFound(b.scope === 'site' ? 'Site' : 'Router');
      await tx.delete(portalThemeAssignments).where(and(eq(portalThemeAssignments.scope, b.scope), eq(portalThemeAssignments.targetId, b.targetId)));
      if (b.themeId) {
        const [t] = await tx.select({ id: portalThemes.id }).from(portalThemes).where(eq(portalThemes.id, b.themeId));
        if (!t) throw notFound('Theme', 'THEME_NOT_FOUND');
        await tx.insert(portalThemeAssignments).values({ tenantId: s.tenantId, themeId: b.themeId, scope: b.scope, targetId: b.targetId });
      }
      return { scope: b.scope, targetId: b.targetId, themeId: b.themeId };
    });
  }

  private async write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.tx(fn);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('THEME_NAME_TAKEN', 'A theme with this name already exists');
      throw err;
    }
  }
}
