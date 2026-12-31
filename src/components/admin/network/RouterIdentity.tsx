import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { routerApi } from "@/lib/router-api";
import type { NasDevice, RouterIdentity } from "@/lib/router-types";
import { CodeBlock } from "./CopyButton";

const KEY = ["admin", "nas", "identity"];

/** Whether each router is who it says it is. */
export function useRouterIdentity(enabled: boolean) {
  const q = useQuery({ queryKey: KEY, queryFn: routerApi.identity, enabled, refetchInterval: 30_000 });
  return new Map((q.data?.routers ?? []).map((r) => [r.id, r]));
}

/** At most one line about the router's keys, and one about the address it gives. */
export function RouterIdentityLine({ identity: r }: { identity?: RouterIdentity }) {
  if (!r || r.state === "no_key") return null;
  if (r.blocked) {
    return (
      <p className="mt-0.5 text-xs text-danger">
        Blocked {relativeTime(r.blocked.at)}. {r.blocked.hubs.length > 0 && `${r.blocked.hubs.map((h) => `${h.name}: ${h.confirmed ? "confirmed" : "waiting"}`).join(" · ")}. `}To use it again, run the setup command: it makes new keys.
      </p>
    );
  }
  const key: [string, string] =
    r.state === "duplicate"
      ? ["text-warning", "Another router has the same tunnel key. Give this one new keys."]
      : r.needsNewKey
        ? ["text-warning", "This router needs a new tunnel key. Run the setup command again."]
        : r.change
          ? ["text-muted-foreground", r.change.state === "waiting" ? "New keys: waiting for the command to run. The old keys still work." : "New keys: waiting for the router to connect with them. The old keys still work."]
          : r.oldKeyEndsAt
            ? ["text-muted-foreground", "New keys in use. The old ones end within 24 hours."]
            : r.state === "different" || r.state === "missing_on_hub"
              ? ["text-warning", "The hub's record of this router differs from NetPort's. It is put right within 5 minutes."]
              : r.keyConfirmedAt
                ? ["text-muted-foreground", "Tunnel key confirmed"]
                : ["text-muted-foreground", "Tunnel key not confirmed yet: the router has not connected with it"];
  const address = r.week.otherRouter
    ? `This router gave another router's address (${r.week.lastClaimed}) ${r.week.otherRouter.toLocaleString("en-KE")} times this week. Check its RADIUS source address.`
    : r.week.unknownAddress
      ? `This router gives an address NetPort does not know (${r.week.lastClaimed}). Set its RADIUS source address to ${r.tunnelIp}.`
      : null;
  return (
    <>
      <p className={`mt-0.5 text-xs ${key[0]}`}>{key[1]}</p>
      {address && <p className="mt-0.5 text-xs text-warning">{address}</p>}
    </>
  );
}

/** New keys for a working router: nothing changes until the command has run and the router connected. */
export function NewKeysDialog({ nas, changing, onClose }: { nas: NasDevice | null; changing: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY });
  const make = useMutation({
    mutationFn: () => routerApi.newKeys(nas!.id),
    onSuccess: refresh,
    onError: (e) => toast({ title: "Couldn't make new keys", description: errorMessage(e), variant: "destructive" }),
  });
  const stop = useMutation({
    mutationFn: () => routerApi.cancelNewKeys(nas!.id),
    onSuccess: () => {
      toast({ title: "Key change stopped", description: "The router stays on its old keys." });
      refresh();
      close();
    },
    onError: (e) => toast({ title: "Couldn't stop the change", description: errorMessage(e), variant: "destructive" }),
  });
  function close() {
    make.reset();
    onClose();
  }
  return (
    <Dialog open={!!nas} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>New keys for {nas?.name}</DialogTitle>
          <DialogDescription>
            Customers stay online. New logins may wait for up to a minute while the router moves. If the new keys don't connect, it goes back to the old ones. The old keys end 24 hours after the move.
          </DialogDescription>
        </DialogHeader>
        {make.data && <CodeBlock title="Paste this in the router's terminal. It works once." text={make.data.command} />}
        <DialogFooter>
          {(changing || make.data) && (
            <Button variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>Stop the change</Button>
          )}
          {make.data ? <Button onClick={close}>Done</Button> : <Button disabled={make.isPending} onClick={() => make.mutate()}>{changing ? "Start again" : "Make new keys"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BlockRouterDialog({ nas, onClose }: { nas: NasDevice | null; onClose: () => void }) {
  const qc = useQueryClient();
  const block = useMutation({
    mutationFn: () => routerApi.blockRouter(nas!.id),
    onSuccess: () => {
      toast({ title: `${nas!.name} is blocked`, description: "Its row shows when each hub has confirmed it." });
      void qc.invalidateQueries({ queryKey: ["admin", "nas"] });
      onClose();
    },
    onError: (e) => toast({ title: "Couldn't block the router", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <AlertDialog open={!!nas} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Block {nas?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            For a router that was stolen, or that someone else can get into. Its keys stop working now, and nobody can log in through it. It only comes back with a new setup command.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it working</AlertDialogCancel>
          <Button variant="destructive" disabled={block.isPending} onClick={() => block.mutate()}>Block this router</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
