import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ListPlus, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { adminApi } from "@/lib/admin-api";
import { formatCustomValue, type CustomField, type CustomValue } from "@/lib/import-api";
import { draftFrom, missingRequiredCustom, useCustomerFields, valuesFrom, type CustomDraft } from "./custom-field-values";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";

const NONE = "__none";

/** Inputs for the ISP's custom fields, by type. */
export function CustomFieldInputs({ fields, draft, onChange, idPrefix = "cf" }: { fields: CustomField[]; draft: CustomDraft; onChange: (d: CustomDraft) => void; idPrefix?: string }) {
  if (!fields.length) return null;
  const set = (k: string, v: string) => onChange({ ...draft, [k]: v });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((f) => {
        const id = `${idPrefix}-${f.key}`;
        const v = draft[f.key] ?? "";
        return (
          <div key={f.key} className="space-y-1.5">
            <Label htmlFor={id}>
              {f.label}
              {f.required && <span className="ml-0.5 text-destructive">*</span>}
            </Label>
            {f.type === "select" || f.type === "boolean" ? (
              <Select value={v || NONE} onValueChange={(x) => set(f.key, x === NONE ? "" : x)}>
                <SelectTrigger id={id}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>—</SelectItem>
                  {f.type === "boolean" ? (
                    <>
                      <SelectItem value="true">Yes</SelectItem>
                      <SelectItem value="false">No</SelectItem>
                    </>
                  ) : (
                    f.options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)
                  )}
                </SelectContent>
              </Select>
            ) : (
              <Input id={id} type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"} step="any" maxLength={500} value={v} required={f.required} onChange={(e) => set(f.key, e.target.value)} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Customer profile card: old-system reference and custom fields, editable by staff who can edit customers. */
export function CustomerFieldsCard({ customerId, values, externalRef, sourceSystem, canEdit }: { customerId: string; values: Record<string, CustomValue>; externalRef: string | null | undefined; sourceSystem: string | null | undefined; canEdit: boolean }) {
  const qc = useQueryClient();
  const { data: fields = [] } = useCustomerFields();
  const [draft, setDraft] = useState<CustomDraft | null>(null);
  const save = useMutation({
    mutationFn: (d: CustomDraft) => adminApi.updateCustomer(customerId, { customFields: valuesFrom(fields, d, values) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
      void qc.invalidateQueries({ queryKey: ["admin", "customers"] });
      setDraft(null);
      toast({ title: "Details saved" });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  // Values saved under a field that has since been archived are still shown, read-only.
  const orphans = Object.keys(values).filter((k) => !fields.some((f) => f.key === k));
  if (!fields.length && !orphans.length && !externalRef) return null;
  const missing = draft ? missingRequiredCustom(fields, draft) : [];

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><ListPlus className="h-4 w-4 text-primary" /> More details</h2>
        {canEdit && fields.length > 0 && !draft && (
          <Button size="sm" variant="ghost" aria-label="Edit more details" onClick={() => setDraft(draftFrom(fields, values))}><Pencil className="mr-1 h-3.5 w-3.5" /> Edit</Button>
        )}
      </div>
      {draft ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!missing.length) save.mutate(draft);
          }}
        >
          <CustomFieldInputs fields={fields} draft={draft} onChange={setDraft} idPrefix="detail" />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || missing.length > 0}>{save.isPending ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      ) : (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {externalRef && (
            <div>
              <dt className="text-xs text-muted-foreground">ID in {sourceSystem && sourceSystem !== "spreadsheet" ? sourceSystem : "the old system"}</dt>
              <dd className="font-mono">{externalRef}</dd>
            </div>
          )}
          {fields.map((f) => (
            <div key={f.key}>
              <dt className="text-xs text-muted-foreground">{f.label}</dt>
              <dd>{formatCustomValue(f, values[f.key])}</dd>
            </div>
          ))}
          {orphans.map((k) => (
            <div key={k}>
              <dt className="text-xs text-muted-foreground">{k} (archived)</dt>
              <dd>{String(values[k])}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
