import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService, type Tx } from '../database/database.service';
import { customFieldDefinitions, type CustomFieldEntity } from '../database/schema';
import { conflict, notFound, unprocessable } from '../common/errors';
import { coerceCustom, type CustomFieldDef, type CustomValue } from './import-fields';

export const CUSTOM_FIELD_ENTITIES = ['customer', 'service', 'site'] as const;
const MAX_FIELDS_PER_ENTITY = 40;

export const customFieldInputSchema = z
  .object({
    entity: z.enum(CUSTOM_FIELD_ENTITIES),
    label: z.string().trim().min(1).max(60),
    /** Optional: derived from the label when omitted. Never changes once created. */
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lower-case letters, digits and _ (start with a letter)')
      .optional(),
    type: z.enum(['text', 'number', 'date', 'select', 'boolean']),
    options: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
    required: z.boolean().default(false),
    showInList: z.boolean().default(false),
    sortOrder: z.number().int().min(0).max(1000).default(0),
  })
  .strict()
  .refine((f) => f.type !== 'select' || f.options.length >= 2, { message: 'A list needs at least two options', path: ['options'] })
  .refine((f) => new Set(f.options.map((o) => o.toLowerCase())).size === f.options.length, { message: 'Options must be different', path: ['options'] });

export const customFieldPatchSchema = z
  .object({
    label: z.string().trim().min(1).max(60).optional(),
    options: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
    required: z.boolean().optional(),
    showInList: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
  })
  .strict();

type DefRow = typeof customFieldDefinitions.$inferSelect;

export const keyFromLabel = (label: string) =>
  `${/^[a-z]/.test(label.toLowerCase()) ? '' : 'f_'}${label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')}`.slice(0, 40) || 'field';

export function toCustomFieldDto(d: DefRow) {
  return {
    id: d.id,
    entity: d.entity,
    key: d.key,
    label: d.label,
    type: d.type,
    options: d.options,
    required: d.required,
    showInList: d.showInList,
    sortOrder: d.sortOrder,
    archived: !!d.archivedAt,
  };
}

/**
 * The ISP's own fields (MASTER_PLAN §25.2) on customers, services and sites. Values live in each
 * row's `custom_fields` jsonb, keyed by the definition's key; every write is validated here.
 */
@Injectable()
export class CustomFieldsService {
  constructor(private readonly db: DatabaseService) {}

  async list(entity?: CustomFieldEntity, opts: { includeArchived?: boolean } = {}) {
    return this.db.tx(async (tx) => (await this.defs(tx, entity, opts.includeArchived)).map(toCustomFieldDto));
  }

  async defs(tx: Tx, entity?: CustomFieldEntity, includeArchived = false): Promise<DefRow[]> {
    return tx
      .select()
      .from(customFieldDefinitions)
      .where(and(entity ? eq(customFieldDefinitions.entity, entity) : undefined, includeArchived ? undefined : isNull(customFieldDefinitions.archivedAt)))
      .orderBy(asc(customFieldDefinitions.sortOrder), asc(customFieldDefinitions.label));
  }

  async create(tenantId: string, raw: z.input<typeof customFieldInputSchema>) {
    const b = customFieldInputSchema.parse(raw);
    const key = b.key ?? keyFromLabel(b.label);
    return this.db.tx(async (tx) => {
      const [{ n }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(customFieldDefinitions)
        .where(and(eq(customFieldDefinitions.entity, b.entity), isNull(customFieldDefinitions.archivedAt)));
      if (n >= MAX_FIELDS_PER_ENTITY) throw unprocessable('TOO_MANY_FIELDS', `Up to ${MAX_FIELDS_PER_ENTITY} fields each for customers, services and sites`);
      const [row] = await tx
        .insert(customFieldDefinitions)
        .values({ tenantId, entity: b.entity, key, label: b.label, type: b.type, options: b.type === 'select' ? b.options : [], required: b.required, showInList: b.showInList, sortOrder: b.sortOrder })
        .onConflictDoNothing()
        .returning();
      if (!row) throw conflict('FIELD_KEY_TAKEN', `There is already a field "${key}". Pick another name.`);
      return toCustomFieldDto(row);
    });
  }

  async update(id: string, raw: z.input<typeof customFieldPatchSchema>) {
    const b = customFieldPatchSchema.parse(raw);
    return this.db.tx(async (tx) => {
      const [d] = await tx.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.id, id)).for('update');
      if (!d) throw notFound('Field', 'FIELD_NOT_FOUND');
      if (b.options && d.type === 'select') {
        if (b.options.length < 2) throw unprocessable('FIELD_OPTIONS', 'A list needs at least two options');
        if (new Set(b.options.map((o) => o.toLowerCase())).size !== b.options.length) throw unprocessable('FIELD_OPTIONS', 'Options must be different');
      }
      const [row] = await tx
        .update(customFieldDefinitions)
        .set({ ...b, ...(b.options && d.type !== 'select' ? { options: [] } : {}), updatedAt: new Date() })
        .where(eq(customFieldDefinitions.id, id))
        .returning();
      return toCustomFieldDto(row);
    });
  }

  /** Archive, not delete: values already stored stay readable, and the key stays reserved. */
  async archive(id: string, archived: boolean) {
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .update(customFieldDefinitions)
        .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
        .where(eq(customFieldDefinitions.id, id))
        .returning();
      if (!row) throw notFound('Field', 'FIELD_NOT_FOUND');
      return toCustomFieldDto(row);
    });
  }

  /**
   * Validates values for a write. `current` is what the row already holds (a patch merges onto
   * it; `null` clears a value). Unknown keys are refused, so typos never become silent data.
   */
  async validate(tx: Tx, entity: CustomFieldEntity, values: Record<string, unknown>, current: Record<string, CustomValue> = {}): Promise<Record<string, CustomValue>> {
    const defs = await this.defs(tx, entity);
    return applyCustomValues(defs.map(defOf), values, current);
  }
}

export const defOf = (d: DefRow): CustomFieldDef & { archived?: boolean } => ({ key: d.key, label: d.label, type: d.type, options: d.options, required: d.required });

/** Pure core of `validate` (also used by the importer with its own date format). */
export function applyCustomValues(
  defs: CustomFieldDef[],
  values: Record<string, unknown>,
  current: Record<string, CustomValue> = {},
  parse: (def: CustomFieldDef, raw: unknown) => ReturnType<typeof coerceCustom> = (def, raw) => coerceCustom(def, raw),
): Record<string, CustomValue> {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const errors: { field: string; message: string }[] = [];
  const out: Record<string, CustomValue> = { ...current };
  for (const [key, raw] of Object.entries(values)) {
    const def = byKey.get(key);
    if (!def) {
      errors.push({ field: key, message: `Unknown field "${key}"` });
      continue;
    }
    const r = parse(def, raw);
    if (!r.ok) errors.push({ field: key, message: r.message });
    else if (r.value === null) delete out[key];
    else out[key] = r.value;
  }
  for (const d of defs) if (d.required && out[d.key] === undefined && !errors.some((e) => e.field === d.key)) errors.push({ field: d.key, message: `${d.label} is required` });
  if (errors.length) throw unprocessable('CUSTOM_FIELDS_INVALID', errors[0].message, { errors });
  return out;
}
