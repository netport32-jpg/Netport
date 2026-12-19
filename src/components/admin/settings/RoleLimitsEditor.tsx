import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api";
import type { StaffRole } from "@/lib/advanced-types";

/**
 * How much extra time this role may give on its own (MASTER_PLAN §23). Above it, a request goes
 * to someone whose role allows more. "No limit" is for owners and managers only.
 */
export function RoleLimitsEditor({ role, canEdit }: { role: StaffRole; canEdit: boolean }) {
  const qc = useQueryClient();
  const current = role.limits?.extendDays;
  const [unlimited, setUnlimited] = useState(current === null);
  const [days, setDays] = useState(String(current ?? 1));
  useEffect(() => {
    setUnlimited(role.limits?.extendDays === null);
    setDays(String(role.limits?.extendDays ?? 1));
  }, [role]);

  const save = useMutation({
    mutationFn: () => api.put<StaffRole>(`/roles/${role.id}/limits`, { extendDays: unlimited ? null : Number(days) }),
    onSuccess: () => {
      toast.success("Limit saved");
      void qc.invalidateQueries({ queryKey: ["adv", "roles"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const n = Number(days);
  const valid = unlimited || (Number.isInteger(n) && n >= 0 && n <= 366);
  const dirty = unlimited ? current !== null : current !== n;

  return (
    <div className="mt-4 flex flex-wrap items-end gap-4 rounded-xl border border-border/60 bg-background p-4">
      <div className="min-w-[14rem] flex-1">
        <p className="text-sm font-semibold">Extra time limit</p>
        <p className="text-xs text-muted-foreground">Most this role can give a customer without approval. 0 means every extension needs approval.</p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={unlimited} onCheckedChange={setUnlimited} disabled={!canEdit} />
        No limit
      </label>
      {!unlimited && (
        <div className="flex items-center gap-2">
          <Label htmlFor="extend-days" className="sr-only">
            Days
          </Label>
          <Input id="extend-days" type="number" min={0} max={366} className="w-20" value={days} onChange={(e) => setDays(e.target.value)} disabled={!canEdit} />
          <span className="text-sm text-muted-foreground">days</span>
        </div>
      )}
      {canEdit && (
        <Button size="sm" disabled={!valid || !dirty || save.isPending} onClick={() => save.mutate()}>
          Save limit
        </Button>
      )}
    </div>
  );
}
