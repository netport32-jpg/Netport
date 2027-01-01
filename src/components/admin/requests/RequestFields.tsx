import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { adminApi } from "@/lib/admin-api";
import { nairobiDate, type ConnectionRequest } from "@/lib/connection-requests-api";
import { NO_PLAN, draftProblem, type RequestDraft } from "./request-draft";

/** Packages for a home line. `keepId` stays listed even when it is no longer sold. */
function useHomePackages(enabled = true, keepId?: string) {
  const { can } = useAdminPermissions();
  const canList = can("plans.view");
  const q = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans, enabled: enabled && canList });
  return { canList, loading: q.isLoading, failed: q.isError, plans: (q.data ?? []).filter((p) => p.id === keepId || (p.isActive && p.kind !== "hotspot")) };
}

/** `current` is shown when the list can't be, so the chosen package is never blank. */
export function PackageSelect({ id, value, onChange, current, allowNone }: { id: string; value: string; onChange: (v: string) => void; current: ConnectionRequest["plan"]; allowNone?: boolean }) {
  const { plans, canList, loading, failed } = useHomePackages(true, current?.id);
  const missing = current && !plans.some((p) => p.id === current.id) ? current : null;
  const none = canList && !loading && !failed && plans.length === 0 && !missing;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Package</Label>
      <Select value={value} onValueChange={onChange} disabled={!canList || loading || (none && !allowNone)}>
        <SelectTrigger id={id}><SelectValue placeholder={loading ? "Loading…" : none ? "No home packages yet" : "Choose a package"} /></SelectTrigger>
        <SelectContent>
          {allowNone && <SelectItem value={NO_PLAN}>Not chosen yet</SelectItem>}
          {missing && <SelectItem value={missing.id}>{missing.name} · KES {missing.price.toLocaleString("en-KE")}</SelectItem>}
          {plans.map((p) => (
            <SelectItem key={p.id} value={p.id}>{p.name} · KES {p.price.toLocaleString("en-KE")}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!canList && <p className="text-xs text-muted-foreground">Your role can't see the package list.</p>}
      {none && (
        <p className="text-xs text-muted-foreground">
          You have no home packages on sale (hotspot packages can't be used here). <Link to="/admin/plans" className="text-primary underline-offset-4 hover:underline">Add a package</Link>, then come back.
        </p>
      )}
      {failed && <p className="text-xs text-danger">Couldn't load your packages. Close this and try again.</p>}
    </div>
  );
}

export function RequestFields({ draft, onChange, showErrors, current = null }: { draft: RequestDraft; onChange: (d: RequestDraft) => void; showErrors: boolean; current?: ConnectionRequest["plan"] }) {
  const set = (k: keyof RequestDraft) => (v: string) => onChange({ ...draft, [k]: v });
  const problem = showErrors ? draftProblem(draft) : null;
  const errorFor = (k: string) => (problem?.field === k ? problem.message : null);
  const text = (k: "fullName" | "phone" | "altPhone" | "email" | "area" | "address", label: string, props: React.ComponentProps<typeof Input> = {}) => {
    const error = errorFor(k);
    return (
      <div className="space-y-1.5">
        <Label htmlFor={`req-${k}`}>{label}</Label>
        <Input id={`req-${k}`} value={draft[k]} onChange={(e) => set(k)(e.target.value)} aria-invalid={!!error} aria-describedby={error ? `req-${k}-error` : undefined} {...props} />
        {error && <p id={`req-${k}-error`} className="text-sm text-danger">{error}</p>}
      </div>
    );
  };
  return (
    <div className="grid gap-3">
      {text("fullName", "Full name", { maxLength: 120 })}
      <div className="grid gap-3 sm:grid-cols-2">
        {text("phone", "Phone", { type: "tel", inputMode: "tel", placeholder: "0712 345 678" })}
        {text("altPhone", "Other phone (optional)", { type: "tel", inputMode: "tel" })}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {text("area", "Estate or building", { maxLength: 120, placeholder: "Kahawa West" })}
        {text("address", "House and directions (optional)", { maxLength: 300 })}
      </div>
      <PackageSelect id="req-plan" value={draft.planId} onChange={set("planId")} current={current} allowNone />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="req-date">Day they prefer (optional)</Label>
          <Input id="req-date" type="date" min={nairobiDate()} max={nairobiDate(60)} value={draft.preferredDate} onChange={(e) => set("preferredDate")(e.target.value)} />
        </div>
        {text("email", "Email (optional)", { type: "email", maxLength: 160 })}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="req-notes">Notes (optional)</Label>
        <Textarea id="req-notes" rows={3} maxLength={500} value={draft.notes} onChange={(e) => set("notes")(e.target.value)} />
      </div>
    </div>
  );
}
