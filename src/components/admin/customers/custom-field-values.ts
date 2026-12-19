/** Custom field form values (pure helpers + the shared query), used by the customer forms. */
import { useQuery } from "@tanstack/react-query";
import { customFieldsApi, customFieldsKey, type CustomField, type CustomValue } from "@/lib/import-api";

/** Form state: every value as the string its input holds ("" = empty). */
export type CustomDraft = Record<string, string>;

export const useCustomerFields = (enabled = true) =>
  useQuery({ queryKey: customFieldsKey("customer"), queryFn: () => customFieldsApi.list("customer"), enabled, staleTime: 60_000 });

export function draftFrom(fields: CustomField[], values: Record<string, CustomValue> = {}): CustomDraft {
  return Object.fromEntries(fields.map((f) => [f.key, values[f.key] === undefined ? "" : String(values[f.key])]));
}

/** Draft → API values: typed, "" → null (clears), untouched keys left out. */
export function valuesFrom(fields: CustomField[], draft: CustomDraft, original: Record<string, CustomValue> = {}): Record<string, CustomValue | null> {
  const out: Record<string, CustomValue | null> = {};
  for (const f of fields) {
    const raw = (draft[f.key] ?? "").trim();
    const before = original[f.key] === undefined ? "" : String(original[f.key]);
    if (raw === before) continue;
    if (!raw) out[f.key] = null;
    else if (f.type === "number") out[f.key] = Number(raw);
    else if (f.type === "boolean") out[f.key] = raw === "true";
    else out[f.key] = raw;
  }
  return out;
}

export const missingRequiredCustom = (fields: CustomField[], draft: CustomDraft) => fields.filter((f) => f.required && !(draft[f.key] ?? "").trim());


/** One option per line (commas also accepted), trimmed, blanks dropped. */
export const splitOptions = (s: string) => [...new Set(s.split(/\n|,/).map((o) => o.trim()).filter(Boolean))];
