import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { routerApi } from "@/lib/router-api";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import type { NasDevice } from "@/lib/router-types";

/**
 * Removing a router is hard to undo: its tunnel is closed and NetPort forgets it. The dialog says
 * what it affects, makes the ISP move any customers to another router, and asks them to type the
 * router's name, so a slip of the finger can't do it.
 */
export function RemoveRouterDialog({ nas, routers, onClose }: { nas: NasDevice | null; routers: NasDevice[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const [moveTo, setMoveTo] = useState("");
  const check = useQuery({
    queryKey: ["admin", "nas", nas?.id, "removal-check"],
    queryFn: () => routerApi.removalCheck(nas!.id),
    enabled: !!nas,
  });
  const script = useQuery({ queryKey: ["admin", "nas", "removal-script"], queryFn: () => routerApi.removalScript(nas!.id), enabled: !!nas });
  const others = routers.filter((r) => r.id !== nas?.id);
  const logins = check.data?.logins ?? 0;
  const nameOk = !!nas && typed.trim().toLowerCase() === nas.name.trim().toLowerCase();
  const ready = nameOk && check.isSuccess && (logins === 0 || !!moveTo);

  const remove = useMutation({
    mutationFn: () => routerApi.deleteNas(nas!.id, logins > 0 ? moveTo : undefined),
    onSuccess: () => {
      toast({ title: `${nas!.name} removed`, description: logins > 0 ? `Its ${check.data!.customers} customers are now on ${others.find((r) => r.id === moveTo)?.name}.` : undefined });
      void qc.invalidateQueries({ queryKey: ["admin", "nas"] });
      close();
    },
    onError: (e) => toast({ title: "Couldn't remove the router", description: errorMessage(e), variant: "destructive" }),
  });

  function close() {
    setTyped("");
    setMoveTo("");
    onClose();
  }

  return (
    <Dialog open={!!nas} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Remove {nas?.name}?</DialogTitle>
          <DialogDescription>
            NetPort stops managing this router and closes its secure tunnel. This can't be undone: to use it again you would set it up from the start.
          </DialogDescription>
        </DialogHeader>

        {check.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : check.isError ? (
          <p className="text-sm text-danger">{errorMessage(check.error)}</p>
        ) : logins > 0 ? (
          <div className="space-y-2 rounded-lg border border-warning/50 bg-warning-soft p-3 text-sm">
            <p className="flex items-start gap-2 font-medium">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
              {check.data!.customers.toLocaleString("en-KE")} customer{check.data!.customers === 1 ? " is" : "s are"} on this router ({logins} login{logins === 1 ? "" : "s"}).
            </p>
            {others.length ? (
              <div>
                <Label htmlFor="move-to">Move them to</Label>
                <select
                  id="move-to"
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  value={moveTo}
                  onChange={(e) => setMoveTo(e.target.value)}
                >
                  <option value="">Choose a router…</option>
                  {others.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-muted-foreground">Their usernames and passwords stay the same. Use this when you replace a router.</p>
              </div>
            ) : (
              <p>Add the replacement router first, then remove this one and move the customers to it.</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No customers are on this router.</p>
        )}

        {script.data?.script && (
          <details className="rounded-lg border border-border p-3 text-sm">
            <summary className="cursor-pointer font-medium">Also clean the router itself (optional)</summary>
            <p className="mt-2 text-muted-foreground">Paste this in the router's terminal to remove NetPort's settings from it.</p>
            <pre className="mt-2 max-h-40 overflow-auto rounded bg-muted p-2 text-xs">{script.data.script}</pre>
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => void navigator.clipboard.writeText(script.data!.script).then(() => toast({ title: "Copied" }))}
            >
              <Copy className="mr-1 h-3.5 w-3.5" /> Copy
            </Button>
          </details>
        )}

        <div>
          <Label htmlFor="confirm-name">
            Type <b>{nas?.name}</b> to confirm
          </Label>
          <Input id="confirm-name" className="mt-1" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            Keep it
          </Button>
          <Button variant="destructive" disabled={!ready || remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? "Removing…" : "Remove router"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
