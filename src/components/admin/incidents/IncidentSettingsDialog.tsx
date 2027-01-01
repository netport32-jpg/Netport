import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/api";
import { opsApi } from "@/lib/ops-api";
import { incidentsApi, type IncidentPrefs } from "@/lib/incidents-api";

const NOBODY = "__nobody";
const FLAGS: { key: Exclude<keyof IncidentPrefs, "defaultOnCallStaffId">; label: string; hint: string }[] = [
  { key: "autoDetect", label: "Detect outages automatically", hint: "From router heartbeats, uplinks and sudden session drops, checked every minute." },
  { key: "pageOnCall", label: "Page the on-call technician", hint: "SMS and email when an outage is confirmed and when it's resolved." },
  { key: "notifyInApp", label: "Tell affected customers in the app", hint: "Once when confirmed, and again when it's fixed." },
  { key: "notifySms", label: "…and by SMS", hint: "Paid from your message balance (or your own gateway). Off by default." },
  { key: "attachTickets", label: "Join their tickets to the outage", hint: "Closed together when it's resolved, so agents don't answer each one." },
  { key: "pauseSuspensions", label: "Don't cut off affected customers", hint: "Packages that end during an outage aren't suspended until it's resolved." },
];

/** Tenant switches for the incident engine and who gets paged per site (§8.2). */
export function IncidentSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ["admin", "incident-prefs"], queryFn: incidentsApi.prefs, enabled: open });
  const onCall = useQuery({ queryKey: ["admin", "on-call"], queryFn: incidentsApi.onCall, enabled: open });
  const staff = useQuery({ queryKey: ["admin", "staff"], queryFn: opsApi.listStaff, enabled: open });
  const active = (staff.data ?? []).filter((s) => s.status === "active");

  const save = useMutation({
    mutationFn: (patch: Partial<IncidentPrefs>) => incidentsApi.setPrefs(patch),
    onSuccess: (p) => qc.setQueryData(["admin", "incident-prefs"], p),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const assign = useMutation({
    mutationFn: ({ siteId, staffId }: { siteId: string; staffId: string | null }) => incidentsApi.setOnCall(siteId, staffId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "on-call"] }),
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Outage settings</DialogTitle>
          <DialogDescription>Changes save as you make them.</DialogDescription>
        </DialogHeader>
        {!prefs.data ? (
          <Skeleton className="h-64" />
        ) : (
          <div className="space-y-5">
            <div className="space-y-2">
              {FLAGS.map((f) => (
                <div key={f.key} className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-sunken p-3">
                  <div>
                    <p className="text-sm font-semibold">{f.label}</p>
                    <p className="text-xs text-muted-foreground">{f.hint}</p>
                  </div>
                  <Switch
                    checked={prefs.data[f.key]}
                    disabled={save.isPending}
                    onCheckedChange={(v) => save.mutate({ [f.key]: v })}
                    aria-label={f.label}
                  />
                </div>
              ))}
            </div>

            <section className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold">Who gets paged</h3>
                <p className="text-xs text-muted-foreground">Per site, or the default. With nobody set, up to three technicians who manage the network are paged.</p>
              </div>
              <div className="space-y-1.5">
                <Label>Default on-call</Label>
                <StaffSelect value={prefs.data.defaultOnCallStaffId} staff={active} onChange={(id) => save.mutate({ defaultOnCallStaffId: id })} />
              </div>
              {(onCall.data ?? []).map((row) => (
                <div key={row.siteId} className="grid items-center gap-2 sm:grid-cols-[1fr_220px]">
                  <span className="text-sm">{row.siteName}</span>
                  <StaffSelect value={row.staffId} staff={active} onChange={(id) => assign.mutate({ siteId: row.siteId, staffId: id })} />
                </div>
              ))}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function StaffSelect({ value, staff, onChange }: { value: string | null; staff: { id: string; fullName: string }[]; onChange: (id: string | null) => void }) {
  return (
    <Select value={value ?? NOBODY} onValueChange={(v) => onChange(v === NOBODY ? null : v)}>
      <SelectTrigger>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NOBODY}>Nobody set</SelectItem>
        {staff.map((s) => (
          <SelectItem key={s.id} value={s.id}>
            {s.fullName}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
