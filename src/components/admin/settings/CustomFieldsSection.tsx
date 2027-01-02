import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ListPlus, Pencil, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { customFieldsApi, customFieldsKey, type CustomField, type CustomFieldEntity, type CustomFieldType } from "@/lib/import-api";
import { splitOptions } from "@/components/admin/customers/custom-field-values";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { SectionHeader } from "./SectionHeader";

const CUSTOM_FIELD_TYPES: Record<CustomFieldType, string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  select: "List of options",
  boolean: "Yes / No",
};
const ENTITIES: Record<CustomFieldEntity, string> = { customer: "Customers", service_account: "Services", site: "Sites" };

interface Draft {
  id?: string;
  entity: CustomFieldEntity;
  label: string;
  type: CustomFieldType;
  options: string;
  required: boolean;
  showInList: boolean;
}

/** The ISP's own fields on customers, services and sites (MASTER_PLAN §25.2). */
export function CustomFieldsSection() {
  const qc = useQueryClient();
  const { data: fields } = useQuery({ queryKey: customFieldsKey(undefined, true), queryFn: () => customFieldsApi.list(undefined, true) });
  const [draft, setDraft] = useState<Draft | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["admin", "custom-fields"] });
  const save = useMutation({
    mutationFn: (d: Draft) => {
      const options = d.type === "select" ? splitOptions(d.options) : [];
      return d.id
        ? customFieldsApi.update(d.id, { label: d.label.trim(), required: d.required, showInList: d.showInList, ...(d.type === "select" ? { options } : {}) })
        : customFieldsApi.create({ entity: d.entity, label: d.label.trim(), type: d.type, options, required: d.required, showInList: d.showInList });
    },
    onSuccess: (f) => {
      void refresh();
      setDraft(null);
      toast({ title: `“${f.label}” saved` });
    },
    onError: (e) => toast({ title: "Couldn't save the field", description: errorMessage(e), variant: "destructive" }),
  });
  const archive = useMutation({
    mutationFn: (f: CustomField) => customFieldsApi.archive(f.id, !f.archived),
    onSuccess: (f) => {
      void refresh();
      toast({ title: f.archived ? `“${f.label}” archived` : `“${f.label}” restored`, description: f.archived ? "Values already saved are kept; the field is hidden." : undefined });
    },
    onError: (e) => toast({ title: "Couldn't change the field", description: errorMessage(e), variant: "destructive" }),
  });

  const groups = (Object.keys(ENTITIES) as CustomFieldEntity[]).map((e) => ({ entity: e, items: (fields ?? []).filter((f) => f.entity === e) }));
  const optionCount = draft?.type === "select" ? splitOptions(draft.options).length : 0;
  const invalid = !draft || draft.label.trim().length < 1 || (draft.type === "select" && optionCount < 2);

  return (
    <article className="space-y-4 rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SectionHeader icon={ListPlus} guide="customFields" title="Custom fields" subtitle="Your own details on customers, services and sites, such as block, ONT serial or estate. Searchable, and filled in by imports." />
        <Button size="sm" onClick={() => setDraft({ entity: "customer", label: "", type: "text", options: "", required: false, showInList: false })}>
          <Plus className="mr-1 h-4 w-4" /> Add field
        </Button>
      </div>

      {fields && fields.length === 0 && <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">No custom fields yet.</p>}
      {groups
        .filter((g) => g.items.length)
        .map((g) => (
          <div key={g.entity} className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{ENTITIES[g.entity]}</p>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {g.items.map((f) => (
                <li key={f.id} className={`flex flex-wrap items-center gap-3 px-3 py-2.5 ${f.archived ? "opacity-60" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {f.label} <span className="font-mono text-xs text-muted-foreground">{f.key}</span>
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {CUSTOM_FIELD_TYPES[f.type]}
                      {f.type === "select" && `: ${f.options.join(", ")}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {f.required && <Badge variant="secondary">Required</Badge>}
                    {f.showInList && <Badge variant="secondary">In list</Badge>}
                    {f.archived && <Badge variant="outline">Archived</Badge>}
                  </div>
                  {!f.archived && (
                    <Button size="icon" variant="ghost" aria-label={`Edit ${f.label}`} onClick={() => setDraft({ id: f.id, entity: f.entity, label: f.label, type: f.type, options: f.options.join("\n"), required: f.required, showInList: f.showInList })}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                  )}
                  <Button size="icon" variant="ghost" aria-label={f.archived ? `Restore ${f.label}` : `Archive ${f.label}`} disabled={archive.isPending} onClick={() => archive.mutate(f)}>
                    {f.archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ))}

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{draft?.id ? "Edit field" : "New custom field"}</DialogTitle>
            <DialogDescription>{draft?.id ? "The type can't change once values are saved." : "Shown on the profile and filled in by imports."}</DialogDescription>
          </DialogHeader>
          {draft && (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!invalid) save.mutate(draft);
              }}
            >
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Applies to</Label>
                  <Select value={draft.entity} disabled={!!draft.id} onValueChange={(v) => setDraft({ ...draft, entity: v as CustomFieldEntity })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(ENTITIES).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Type</Label>
                  <Select value={draft.type} disabled={!!draft.id} onValueChange={(v) => setDraft({ ...draft, type: v as CustomFieldType })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(CUSTOM_FIELD_TYPES).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cf-label">Name</Label>
                <Input id="cf-label" autoFocus value={draft.label} maxLength={60} placeholder="e.g. Block" onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
              </div>
              {draft.type === "select" && (
                <div className="space-y-1.5">
                  <Label htmlFor="cf-options">Options</Label>
                  <Textarea id="cf-options" rows={4} value={draft.options} placeholder={"Block A\nBlock B"} onChange={(e) => setDraft({ ...draft, options: e.target.value })} />
                  <p className="text-xs text-muted-foreground">One per line. {optionCount < 2 ? "At least two." : `${optionCount} options.`}</p>
                </div>
              )}
              <div className="space-y-3 rounded-lg border border-border p-3">
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>
                    Required
                    <span className="block text-xs text-muted-foreground">Must be filled when a customer is added or edited.</span>
                  </span>
                  <Switch checked={draft.required} onCheckedChange={(v) => setDraft({ ...draft, required: v })} />
                </label>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>
                    Show in lists
                    <span className="block text-xs text-muted-foreground">Adds a column to the customers table.</span>
                  </span>
                  <Switch checked={draft.showInList} onCheckedChange={(v) => setDraft({ ...draft, showInList: v })} />
                </label>
              </div>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
                <Button type="submit" disabled={invalid || save.isPending}>{save.isPending ? "Saving…" : "Save field"}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </article>
  );
}
