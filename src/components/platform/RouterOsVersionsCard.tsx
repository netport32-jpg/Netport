import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { saasOpsApi, type SafeRouterOsVersions } from "@/lib/s10-api";
import { useAuth } from "@/stores/auth";

/** Oldest RouterOS versions that count as safe, for every ISP. Older ones show as a security update. */
export function RouterOsVersionsCard() {
  const q = useQuery({ queryKey: ["plat", "routeros-versions"], queryFn: saasOpsApi.safeRouterOsVersions });
  return (
    <section className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
      <div>
        <h2 className="font-semibold">Safe RouterOS versions</h2>
        <p className="text-sm text-muted-foreground">
          Routers on an older version show "Security update" to their ISP. Changing this list never updates a router. Check MikroTik's security notices first.
        </p>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-10" />
      ) : q.isError ? (
        <p className="text-sm text-destructive">{errorMessage(q.error)}</p>
      ) : (
        <VersionsForm key={q.data.updatedAt ?? q.data.source} current={q.data} />
      )}
    </section>
  );
}

function VersionsForm({ current }: { current: SafeRouterOsVersions }) {
  const qc = useQueryClient();
  const canEdit = ["owner", "support"].includes(useAuth((s) => s.session?.platformRole) ?? "owner");
  const [versions, setVersions] = useState(current.versions.join(", "));
  const [note, setNote] = useState("");
  const save = useMutation({
    mutationFn: (list: string[] | null) => saasOpsApi.setSafeRouterOsVersions({ versions: list, note: note.trim() || null }),
    onSuccess: (r) => {
      qc.setQueryData(["plat", "routeros-versions"], r);
      toast({ title: "Safe versions saved" });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(versions.split(/[\s,]+/).filter(Boolean));
      }}
    >
      {current.broken && <p className="text-sm text-destructive">The saved list can't be used, so NetPort's built-in list is in use. Save it again.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="ros-versions">Oldest safe version of each branch</Label>
          <Input id="ros-versions" className="font-mono" value={versions} disabled={!canEdit} onChange={(e) => setVersions(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ros-note">Why (optional)</Label>
          <Input id="ros-note" value={note} maxLength={300} disabled={!canEdit} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {current.source === "platform"
          ? `Set by ${current.updatedBy ?? "NetPort"} ${current.updatedAt ? relativeTime(current.updatedAt) : ""}${current.note ? `: ${current.note}` : ""}`
          : `NetPort's built-in list: ${current.builtIn.join(", ")}`}
      </p>
      {canEdit && (
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
          {(current.source === "platform" || current.broken) && (
            <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(null)}>
              Use the built-in list
            </Button>
          )}
        </div>
      )}
    </form>
  );
}
