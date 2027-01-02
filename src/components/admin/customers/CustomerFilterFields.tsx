import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { adminApi } from "@/lib/admin-api";
import { bulkApi, type CustomerFilters } from "@/lib/bulk-api";

const ALL = "all";

/** Status, package, area and expiry: the same four on the customers list and on a change to many. */
export function CustomerFilterFields({ value, onChange }: { value: CustomerFilters; onChange: (v: CustomerFilters) => void }) {
  const id = useId();
  const { can } = useAdminPermissions();
  const plans = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans, enabled: can("plans.view") });
  const areas = useQuery({ queryKey: ["admin", "customer-areas"], queryFn: bulkApi.areas, enabled: can("customers.view") });
  const field = (key: keyof CustomerFilters, label: string, any: string, options: { value: string; label: string }[]) => (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={`${id}-${key}`} className="text-xs text-muted-foreground">{label}</Label>
      <Select value={value[key] ?? ALL} onValueChange={(v) => onChange({ ...value, [key]: v === ALL ? undefined : v })}>
        <SelectTrigger id={`${id}-${key}`}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{any}</SelectItem>
          {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {field("status", "Status", "All statuses", [
        { value: "active", label: "Active" },
        { value: "pending", label: "Pending" },
        { value: "suspended", label: "Suspended" },
        { value: "expired", label: "Expired" },
      ])}
      {field("planId", "Package", "All packages", (plans.data ?? []).map((p) => ({ value: p.id, label: p.name })))}
      {field("area", "Area", "All areas", (areas.data ?? []).map((a) => ({ value: a.area, label: `${a.area} (${a.customers.toLocaleString()})` })))}
      {field("expiry", "Paid time", "Any", [
        { value: "ended", label: "Ran out" },
        { value: "week", label: "Ends within 7 days" },
        { value: "later", label: "Ends later" },
      ])}
    </div>
  );
}
