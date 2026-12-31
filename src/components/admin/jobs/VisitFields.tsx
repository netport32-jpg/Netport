import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { opsApi } from "@/lib/ops-api";

/** Who goes. "none" means nobody yet. */
export function TechnicianSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const { can } = useAdminPermissions();
  const canList = can("staff.view");
  const staff = useQuery({ queryKey: ["admin", "staff"], queryFn: opsApi.listStaff, enabled: canList });
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Technician</Label>
      <Select value={value} onValueChange={onChange} disabled={!canList}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Nobody yet</SelectItem>
          {(staff.data ?? []).filter((s) => s.status === "active").map((s) => (
            <SelectItem key={s.id} value={s.id}>{s.fullName}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!canList && <p className="text-xs text-muted-foreground">Your role can't see the staff list. Someone who can will choose the technician.</p>}
      {staff.isError && <p className="text-xs text-danger">Couldn't load your staff. You can choose the technician later.</p>}
    </div>
  );
}

/** The visit window, as `datetime-local` values. */
export function VisitWindowFields({ idPrefix, start, end, onStart, onEnd }: { idPrefix: string; start: string; end: string; onStart: (v: string) => void; onEnd: (v: string) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-start`}>From</Label>
        <Input id={`${idPrefix}-start`} type="datetime-local" value={start} onChange={(e) => onStart(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-end`}>To</Label>
        <Input id={`${idPrefix}-end`} type="datetime-local" value={end} min={start || undefined} onChange={(e) => onEnd(e.target.value)} />
      </div>
    </div>
  );
}
