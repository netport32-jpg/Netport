/**
 * Mapping importer and custom fields (MASTER_PLAN §25). Mirrors backend/src/imports.
 */
import { api } from "./api";
import type { UUID } from "./types";

export type ImportTarget = "customers" | "payments";
export type CustomFieldEntity = "customer" | "service_account" | "site";
export type CustomFieldType = "text" | "number" | "date" | "select" | "boolean";
export type CustomValue = string | number | boolean;

export interface CustomField {
  id: UUID;
  entity: CustomFieldEntity;
  key: string;
  label: string;
  type: CustomFieldType;
  options: string[];
  required: boolean;
  showInList: boolean;
  sortOrder: number;
  archived: boolean;
}

export interface CustomFieldInput {
  entity: CustomFieldEntity;
  label: string;
  type: CustomFieldType;
  options?: string[];
  required?: boolean;
  showInList?: boolean;
}

export type CustomFieldPatch = Partial<Pick<CustomField, "label" | "options" | "required" | "showInList" | "sortOrder">>;

export interface ImportFieldDef {
  key: string;
  label: string;
  required?: boolean;
  hint?: string;
  type?: CustomFieldType;
}

export interface ImportMapping {
  /** Field key (or `custom.<key>`) → header in their file. */
  columns: Record<string, string>;
  dateFormat: "dmy" | "mdy" | "ymd";
  balanceMeaning: "credit" | "owed";
  defaultServiceType: "pppoe" | "hotspot";
  defaultNasId?: UUID;
  planMap: Record<string, UUID>;
  sourceSystem?: string;
}

export interface ImportPayload {
  target: ImportTarget;
  fileName?: string;
  headers: string[];
  rows: string[][];
  mapping: ImportMapping;
  firstLine?: number;
}

export interface RowIssue {
  row: number;
  field: string | null;
  message: string;
}

export interface DryRunResult {
  target: ImportTarget;
  totalRows: number;
  willCreate: number;
  willSkip: number;
  errorCount: number;
  errors: RowIssue[];
  skipped: RowIssue[];
  preview: Record<string, unknown>[];
}

export interface ImportRun {
  id: UUID;
  target: ImportTarget;
  fileName: string | null;
  sourceSystem: string | null;
  status: "completed" | "failed" | "undone";
  totalRows: number;
  createdCount: number;
  skippedCount: number;
  errorCount: number;
  createdAt: string;
  completedAt: string | null;
  undoneAt: string | null;
  canUndo: boolean;
}

export interface SavedMapping {
  id: UUID;
  name: string;
  target: ImportTarget;
  mapping: ImportMapping;
  updatedAt: string;
}

export interface UndoResult extends ImportRun {
  removed: number;
  kept: { id: UUID; accountNumber: string; reason: string }[];
}

export const CUSTOM_PREFIX = "custom.";

export const customFieldsKey = (entity?: CustomFieldEntity, archived = false) => ["admin", "custom-fields", entity ?? "all", archived] as const;

export const importsApi = {
  fields: (target: ImportTarget, headers: string[]) =>
    api.post<{ fields: ImportFieldDef[]; customFields: ImportFieldDef[]; guess: Record<string, string> }>("/imports/fields", { target, headers }),
  dryRun: (p: ImportPayload) => api.post<DryRunResult>("/imports/dry-run", p),
  run: (p: ImportPayload) => api.post<ImportRun & { errors: RowIssue[] }>("/imports", p),
  list: () => api.get<ImportRun[]>("/imports"),
  get: (id: UUID) => api.get<ImportRun & { errors: RowIssue[] }>(`/imports/${id}`),
  errorsCsv: (id: UUID) => api.text(`/imports/${id}/errors.csv`),
  undo: (id: UUID) => api.post<UndoResult>(`/imports/${id}/undo`),
  mappings: (target?: ImportTarget) => api.get<SavedMapping[]>("/imports/mappings", target ? { target } : undefined),
  saveMapping: (name: string, target: ImportTarget, mapping: ImportMapping) => api.post<SavedMapping>("/imports/mappings", { name, target, mapping }),
  deleteMapping: (id: UUID) => api.del(`/imports/mappings/${id}`),
};

export const customFieldsApi = {
  list: (entity?: CustomFieldEntity, includeArchived = false) =>
    api.get<CustomField[]>("/custom-fields", { ...(entity ? { entity } : {}), ...(includeArchived ? { includeArchived: "true" } : {}) }),
  create: (input: CustomFieldInput) => api.post<CustomField>("/custom-fields", input),
  update: (id: UUID, patch: CustomFieldPatch) => api.patch<CustomField>(`/custom-fields/${id}`, patch),
  archive: (id: UUID, archived: boolean) => api.post<CustomField>(`/custom-fields/${id}/archive`, { archived }),
};

/** How a stored custom value reads on screen. */
export function formatCustomValue(f: Pick<CustomField, "type">, v: CustomValue | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  if (f.type === "boolean") return v ? "Yes" : "No";
  if (f.type === "number") return typeof v === "number" ? v.toLocaleString("en-KE") : String(v);
  if (f.type === "date" && typeof v === "string") {
    const d = new Date(`${v}T00:00:00`);
    return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" });
  }
  return String(v);
}
