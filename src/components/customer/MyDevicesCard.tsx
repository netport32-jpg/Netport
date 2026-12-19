import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Smartphone, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/stores/auth";
import { devicesApi, type HotspotDevice } from "@/lib/hotspot-api";
import { errorMessage } from "@/lib/api";
import { formatAppDate } from "@/components/customer/helpers";
import { toast } from "@/hooks/use-toast";

/** Hotspot devices on my account (§5.3): name them, or free a slot for a new phone. */
export function MyDevicesCard() {
  const session = useAuth((s) => s.session);
  const qc = useQueryClient();
  const key = ["me", "devices"];
  const { data: devices } = useQuery({ queryKey: key, queryFn: devicesApi.mine, enabled: !!session });
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const rename = useMutation({
    mutationFn: (e: { id: string; label: string }) => devicesApi.rename(e.id, e.label.trim() || null),
    onSuccess: () => {
      setEditing(null);
      refresh();
    },
    onError: (e) => toast({ title: "Couldn't rename", description: errorMessage(e), variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (d: HotspotDevice) => devicesApi.removeMine(d.id),
    onSuccess: () => {
      toast({ title: "Device removed", description: "It will need to log in again to use the Wi-Fi." });
      refresh();
    },
    onError: (e) => toast({ title: "Couldn't remove", description: errorMessage(e), variant: "destructive" }),
  });

  if (!devices || devices.length === 0) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <h2 className="text-lg font-semibold">My Wi-Fi devices</h2>
      <p className="text-sm text-muted-foreground">These connect automatically. Remove one to make room for a new phone.</p>
      <ul className="mt-3 divide-y divide-border">
        {devices.map((d) => (
          <li key={d.id} className="flex items-center gap-3 py-2.5">
            <Smartphone className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            {editing?.id === d.id ? (
              <form
                className="flex flex-1 items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  rename.mutate(editing);
                }}
              >
                <Input autoFocus value={editing.label} maxLength={40} onChange={(e) => setEditing({ ...editing, label: e.target.value })} aria-label="Device name" placeholder="e.g. My phone" />
                <Button type="submit" size="icon" variant="ghost" disabled={rename.isPending} aria-label="Save name"><Check className="h-4 w-4" /></Button>
                <Button type="button" size="icon" variant="ghost" onClick={() => setEditing(null)} aria-label="Cancel"><X className="h-4 w-4" /></Button>
              </form>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{d.label || d.mac}</p>
                  <p className="text-xs text-muted-foreground">Last used {formatAppDate(d.lastSeenAt)}</p>
                </div>
                <Button size="icon" variant="ghost" onClick={() => setEditing({ id: d.id, label: d.label ?? "" })} aria-label={`Rename ${d.label || d.mac}`}><Pencil className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(d)} aria-label={`Remove ${d.label || d.mac}`}><Trash2 className="h-4 w-4" /></Button>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
