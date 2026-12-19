import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { ticketCategories, ticketTemplates, type TicketPriority, type TicketTemplateField } from '../database/schema';
import { badRequest, conflict, notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { listOf } from '../common/pagination';
import { toCategoryDto } from './ticket.dto';

export interface CategoryInput {
  slug: string;
  name: string;
  description?: string;
  icon?: string;
  defaultPriority?: TicketPriority;
  slaHours?: number;
  isActive?: boolean;
  sortOrder?: number;
  subjectTemplate: string;
  instructions?: string | null;
  fields?: TicketTemplateField[];
}

export type CategoryPatch = Partial<Omit<CategoryInput, 'slug'>> & { slug?: string };

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; cause?: unknown };
  return e.code === '23505' || isUniqueViolation(e.cause);
}

@Injectable()
export class CategoriesService {
  constructor(private readonly db: DatabaseService) {}

  list(activeOnly: boolean) {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({ c: ticketCategories, t: ticketTemplates })
        .from(ticketCategories)
        .leftJoin(ticketTemplates, eq(ticketTemplates.categoryId, ticketCategories.id))
        .where(activeOnly ? eq(ticketCategories.isActive, true) : undefined)
        .orderBy(asc(ticketCategories.sortOrder), asc(ticketCategories.name));
      return listOf(rows.map((r) => toCategoryDto(r.c, r.t)));
    });
  }

  async create(s: StaffPrincipal, input: CategoryInput) {
    try {
      return await this.db.tx(async (tx) => {
        const [c] = await tx
          .insert(ticketCategories)
          .values({
            tenantId: s.tenantId,
            slug: input.slug,
            name: input.name,
            description: input.description ?? '',
            icon: input.icon ?? 'MessageCircle',
            defaultPriority: input.defaultPriority ?? 'normal',
            slaHours: input.slaHours ?? 24,
            isActive: input.isActive ?? true,
            sortOrder: input.sortOrder ?? 100,
          })
          .returning();
        const [t] = await tx
          .insert(ticketTemplates)
          .values({
            tenantId: s.tenantId,
            categoryId: c.id,
            subjectTemplate: input.subjectTemplate,
            instructions: input.instructions ?? null,
            fields: input.fields ?? [],
          })
          .returning();
        return toCategoryDto(c, t);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('CATEGORY_SLUG_TAKEN', 'A category with this slug already exists');
      throw err;
    }
  }

  async update(id: string, input: CategoryPatch) {
    try {
      return await this.db.tx(async (tx) => {
        const [cur] = await tx.select().from(ticketCategories).where(eq(ticketCategories.id, id)).for('update');
        if (!cur) throw notFound('Ticket category', 'TICKET_CATEGORY_NOT_FOUND');
        if (input.slaHours !== undefined && (input.slaHours < 1 || input.slaHours > 720)) {
          throw badRequest('SLA_INVALID', 'SLA hours must be between 1 and 720');
        }
        const [c] = await tx
          .update(ticketCategories)
          .set({
            ...(input.slug !== undefined ? { slug: input.slug } : {}),
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.icon !== undefined ? { icon: input.icon } : {}),
            ...(input.defaultPriority !== undefined ? { defaultPriority: input.defaultPriority } : {}),
            ...(input.slaHours !== undefined ? { slaHours: input.slaHours } : {}),
            ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
            ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          })
          .where(eq(ticketCategories.id, id))
          .returning();
        let [t] = await tx.select().from(ticketTemplates).where(eq(ticketTemplates.categoryId, id));
        if (
          input.subjectTemplate !== undefined ||
          input.instructions !== undefined ||
          input.fields !== undefined
        ) {
          if (t) {
            [t] = await tx
              .update(ticketTemplates)
              .set({
                ...(input.subjectTemplate !== undefined ? { subjectTemplate: input.subjectTemplate } : {}),
                ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
                ...(input.fields !== undefined ? { fields: input.fields } : {}),
                updatedAt: new Date(),
              })
              .where(eq(ticketTemplates.categoryId, id))
              .returning();
          } else {
            [t] = await tx
              .insert(ticketTemplates)
              .values({
                tenantId: cur.tenantId,
                categoryId: id,
                subjectTemplate: input.subjectTemplate ?? cur.name,
                instructions: input.instructions ?? null,
                fields: input.fields ?? [],
              })
              .returning();
          }
        }
        return toCategoryDto(c, t ?? null);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('CATEGORY_SLUG_TAKEN', 'A category with this slug already exists');
      throw err;
    }
  }

  /** Soft-deactivate rather than delete so historical tickets keep their category FK. */
  async deactivate(id: string) {
    return this.db.tx(async (tx) => {
      const [c] = await tx
        .update(ticketCategories)
        .set({ isActive: false })
        .where(eq(ticketCategories.id, id))
        .returning();
      if (!c) throw notFound('Ticket category', 'TICKET_CATEGORY_NOT_FOUND');
      const [t] = await tx.select().from(ticketTemplates).where(eq(ticketTemplates.categoryId, id));
      return toCategoryDto(c, t ?? null);
    });
  }
}
