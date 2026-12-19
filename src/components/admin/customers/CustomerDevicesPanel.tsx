import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Smartphone, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { devicesApi, type HotspotDevice } from "@/lib/hotspot-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { toast } from "@/hooks/use-toast";

/** Hotspot devices bound to a customer (§5.3). Removing one also ends its live session. */
export function CustomerDevicesPanel({ customerId, canEdit }: { customerId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = ["admin", "customer", customerId, "devices"];
  const { data: devices, isLoading } = useQuery({ queryKey: key, queryFn: () => devicesApi.forCustomer(customerId) });
  const [removing, setRemoving] = useState<HotspotDevice | null>(null);
  const remove = useMutation({
    mutationFn: (d: HotspotDevice) => devicesApi.removeForCustomer(customerId, d.id),
    onSuccess: () => {
      toast({ title: "Device removed", description: "It was disconnected and needs to log in again." });
      setRemoving(null);
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast({ title: "Couldn't remove device", description: errorMessage(e), variant: "destructive" }),
  });

  if (isLoading || !devices?.length) return null;
  return (
    <section className="rounded-lg border bg-card p-4 space-y-3">
      <div>
        <h2 className="font-semibold">Wi-Fi devices</h2>
        <p className="text-sm text-muted-foreground">Phones and laptops that connect automatically on your hotspots.</p>
      </div>
      <ul className="divide-y">
        {devices.map((d) => (
          <li key={d.id} className="flex items-center gap-3 py-2">
            <Smartphone className="h-4 w-4 text-muted-foreground" aria-hidden />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{d.label || d.mac}</p>
              <p className="text-xs text-muted-foreground">{d.label ? `${d.mac} · ` : ""}Last seen {formatDate(d.lastSeenAt)}</p>
            </div>
            {canEdit && (
              <Button size="icon" variant="ghost" onClick={() => setRemoving(d)} aria-label={`Remove ${d.label || d.mac}`}><Trash2 className="h-4 w-4" /></Button>
            )}
          </li>
        ))}
      </ul>
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this device?</AlertDialogTitle>
            <AlertDialogDescription>{removing?.label || removing?.mac} is disconnected now. It can join again from the Wi-Fi page within the package's device limit.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => removing && remove.mutate(removing)}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
