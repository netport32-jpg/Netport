/**
 * Pure helpers behind the import wizard (no React), so they can be tested on their own.
 */
import { pickColumns, type Sheet } from "@/lib/spreadsheet";
import type { ImportFieldDef, ImportMapping, ImportPayload, ImportTarget, RowIssue, SavedMapping } from "@/lib/import-api";

export const DEFAULT_MAPPING: ImportMapping = { columns: {}, dateFormat: "dmy", balanceMeaning: "credit", defaultServiceType: "pppoe", planMap: {} };

/** Same comparison as the server's package matching: case, spaces and punctuation ignored. */
export const planKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const colOf = (sheet: Sheet, header: string | undefined) => (header ? sheet.headers.indexOf(header) : -1);

const DATE_FIELDS = new Set(["expiresAt", "paidAt"]);

/**
 * Excel keeps dates as day numbers (46418 = 31 Jan 2027); show those as dates next to a date
 * field so the ISP can see we read them right. Day-number range covers 1955–2119.
 */
export function displaySample(v: string, isDate: boolean): string {
  if (!isDate || !/^\d{5}(\.\d+)?$/.test(v)) return v;
  const n = Number(v);
  if (n < 20_000 || n > 80_000) return v;
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86_400_000);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export const isDateField = (f: { key: string; type?: string }) => DATE_FIELDS.has(f.key) || f.type === "date";

/** A few real values from a column, to show next to its mapping. */
export function samplesFor(sheet: Sheet, header: string | undefined, n = 3): string[] {
  const i = colOf(sheet, header);
  if (i < 0) return [];
  const out: string[] = [];
  for (const r of sheet.rows) {
    const v = r[i]?.trim();
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= n) break;
  }
  return out;
}

/** Package names in their file that don't match one of ours by name (need mapping), with row counts. */
export function unmatchedPlans(sheet: Sheet, header: string | undefined, planNames: string[]): { name: string; count: number }[] {
  const i = colOf(sheet, header);
  if (i < 0) return [];
  const ours = new Set(planNames.map(planKey));
  const counts = new Map<string, { name: string; count: number }>();
  for (const r of sheet.rows) {
    const v = r[i]?.trim();
    if (!v || ours.has(planKey(v))) continue;
    const k = planKey(v);
    const e = counts.get(k) ?? { name: v, count: 0 };
    e.count++;
    counts.set(k, e);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}

export const missingRequired = (fields: ImportFieldDef[], columns: Record<string, string>) => fields.filter((f) => f.required && !columns[f.key]);

/** Services need a router: from a column, or the default. */
export const needsDefaultRouter = (target: ImportTarget, m: ImportMapping) => target === "customers" && !!m.columns.username && !m.columns.router && !m.defaultNasId;

/** A saved mapping fits when every column it uses is in this file. */
export const mappingFits = (saved: SavedMapping, headers: string[]) => Object.values(saved.mapping.columns).length > 0 && Object.values(saved.mapping.columns).every((h) => headers.includes(h));

/** Drops mapped columns the file doesn't have (e.g. a saved mapping from a wider export). */
export function fitColumns(columns: Record<string, string>, headers: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(columns).filter(([, h]) => headers.includes(h)));
}

/** What is sent: only the mapped columns, plan map trimmed to names in the file. */
export function buildPayload(sheet: Sheet, target: ImportTarget, fileName: string, m: ImportMapping): ImportPayload {
  const columns = fitColumns(m.columns, sheet.headers);
  const picked = pickColumns(sheet, columns);
  const planMap = Object.fromEntries(Object.entries(m.planMap).filter(([, id]) => !!id));
  return {
    target,
    fileName: fileName.slice(0, 200),
    headers: picked.headers,
    rows: picked.rows,
    firstLine: sheet.firstLine,
    mapping: { ...m, columns, planMap, sourceSystem: m.sourceSystem?.trim() || undefined },
  };
}

const cell = (v: string | number) => {
  const s = String(v);
  // Neutralise spreadsheet formulas (= + - @) so a crafted name can't run in Excel.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** Problems from a dry run as CSV, row numbers as in their file. */
export function issuesCsv(issues: RowIssue[], labelOf: (field: string) => string): string {
  return [["row", "column", "problem"], ...issues.map((e) => [e.row, e.field ? labelOf(e.field) : "", e.message])].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
