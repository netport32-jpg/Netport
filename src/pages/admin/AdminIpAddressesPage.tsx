import { GuideLink } from "@/components/admin/settings/SectionHeader";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { ipamApi, type IpPool, type IpPoolInput, type IpPoolPurpose } from "@/lib/ipam-api";
import { cn } from "@/lib/utils";

const PURPOSE: Record<IpPoolPurpose, string> = { customer_static: "Customer static IPs", infrastructure: "Routers & equipment", other: "Other" };

/** Network → IP addresses: blocks, who holds which static address, and the next free one. */
export default function AdminIpAddressesPage() {
  const { can } = useAdminPermissions();
  const canManage = can("network.manage");
  const q = useQuery({ queryKey: ["ip-pools"], queryFn: ipamApi.list });
  const [editing, setEditing] = useState<IpPool | "new" | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">IP addresses</h1>
          <GuideLink guide="ipAddresses" about="IP addresses" />
          <p className="text-sm text-muted-foreground">Your address blocks, which customer holds each static IP, and the next free one. A new static IP applies at the customer's next connection.</p>
        </div>
        {canManage && (
          <Button onClick={() => setEditing("new")}>
            <Plus className="mr-1 h-4 w-4" /> Add a block
          </Button>
        )}
      </header>

      {canManage && <AssignCard pools={q.data?.data ?? []} />}

      {q.data && (q.data.duplicates.length > 0 || q.data.outsidePools.length > 0) && (
        <section className="space-y-1 rounded-xl border border-warning/40 bg-warning/5 p-4 text-sm">
          {q.data.duplicates.map((d) => (
            <p key={d.ip} className="flex items-start gap-2 text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {d.ip} is given to more than one account: {d.holders.join(", ")}. Only one can connect with it.
            </p>
          ))}
          {q.data.outsidePools.length > 0 && (
            <p className="flex items-start gap-2 text-muted-foreground">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" /> {q.data.outsidePools.length} static IP{q.data.outsidePools.length === 1 ? " is" : "s are"} outside every block:{" "}
              {q.data.outsidePools.slice(0, 8).map((o) => `${o.ip} (${o.username})`).join(", ")}
              {q.data.outsidePools.length > 8 ? "…" : ""}. Add the block they belong to so they're counted.
            </p>
          )}
        </section>
      )}

      {q.isLoading ? (
        <Skeleton className="h-48 w-full rounded-xl" />
      ) : q.isError ? (
        <EmptyState title="Couldn't load IP blocks" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : !q.data?.data.length ? (
        <EmptyState title="No IP blocks yet" description="Add the public or private blocks you hand out as static IPs, e.g. 41.90.12.0/26 from your upstream." />
      ) : (
        <div className="space-y-3">
          {q.data.data.map((p) => {
            const pct = p.size ? Math.round(((p.used + p.reservedCount) / p.size) * 100) : 0;
            return (
              <section key={p.id} className="rounded-xl border border-border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold">
                      {p.name} <span className="font-mono text-sm font-normal text-muted-foreground">{p.cidr}</span>
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      {PURPOSE[p.purpose]} · {p.firstHost} – {p.lastHost}
                      {p.gateway ? ` · gateway ${p.gateway}` : ""}
                      {p.siteName ? ` · ${p.siteName}` : ""}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setOpen(open === p.id ? null : p.id)}>
                      {open === p.id ? "Hide" : "Who has what"}
                    </Button>
                    {canManage && (
                      <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
                        Edit
                      </Button>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-3 text-xs">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                    <div className={cn("h-full rounded-full", pct >= 90 ? "bg-danger" : pct >= 75 ? "bg-warning" : "bg-primary")} style={{ width: `${pct}%` }} />
                  </div>
                  <span className="shrink-0 tabular-nums">
                    {p.used} used · {p.reservedCount} reserved · <b>{p.free} free</b>
                    {p.nextFree ? ` · next ${p.nextFree}` : " · full"}
                  </span>
                </div>
                {open === p.id && <PoolAssignments id={p.id} />}
              </section>
            );
          })}
        </div>
      )}
      {editing && <PoolDialog pool={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function PoolAssignments({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["ip-pools", id], queryFn: () => ipamApi.detail(id) });
  if (q.isLoading) return <Skeleton className="mt-3 h-16 w-full" />;
  if (!q.data?.assignments.length) return <p className="mt-3 text-sm text-muted-foreground">No static IPs given out from this block yet.</p>;
  return (
    <table className="mt-3 w-full text-sm">
      <thead className="text-xs text-muted-foreground">
        <tr>
          <th className="text-left font-normal">Address</th>
          <th className="text-left font-normal">Customer</th>
          <th className="text-left font-normal">PPPoE username</th>
        </tr>
      </thead>
      <tbody>
        {q.data.assignments.map((a) => (
          <tr key={a.serviceAccountId} className="border-t border-border/60">
            <td className="py-1.5 font-mono">{a.ip}</td>
            <td>
              <Link to={`/admin/customers/${a.customerId}`} className="text-primary hover:underline">
                {a.customerName}
              </Link>
            </td>
            <td className="font-mono text-xs">{a.username}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AssignCard({ pools }: { pools: IpPool[] }) {
  const qc = useQueryClient();
  const [username, setUsername] = useState("");
  const [mode, setMode] = useState<string>("auto");
  const [ip, setIp] = useState("");
  const statics = pools.filter((p) => p.purpose === "customer_static");
  const poolId = mode !== "manual" && mode !== "remove" ? (mode === "auto" ? statics.find((p) => p.free > 0)?.id : mode) : undefined;
  const assign = useMutation({
    mutationFn: () => ipamApi.assign({ username, ...(mode === "manual" ? { ip } : mode === "remove" ? { ip: null } : { poolId }) }),
    onSuccess: (r) => {
      toast({ title: r.ip ? `${r.username} now has ${r.ip}` : `${r.username} is back on a dynamic address`, description: "It applies when the customer next connects. Disconnect their session to apply it now." });
      setUsername("");
      setIp("");
      void qc.invalidateQueries({ queryKey: ["ip-pools"] });
    },
    onError: (e) => toast({ title: "Couldn't assign", description: errorMessage(e), variant: "destructive" }),
  });
  const ready = username.trim() && (mode === "manual" ? ip.trim() : mode === "remove" ? true : !!poolId);
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">Give a customer a static IP</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="ip-user">PPPoE username</Label>
          <Input id="ip-user" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. jane.wanjiru" />
        </div>
        <div className="grid gap-1.5">
          <Label>Address</Label>
          <Select value={mode} onValueChange={setMode}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Next free address</SelectItem>
              {statics.map((p) => (
                <SelectItem key={p.id} value={p.id} disabled={p.free === 0}>
                  Next free in {p.name}
                </SelectItem>
              ))}
              <SelectItem value="manual">Type an address</SelectItem>
              <SelectItem value="remove">Remove static IP</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          {mode === "manual" && (
            <>
              <Label htmlFor="ip-addr">IP address</Label>
              <Input id="ip-addr" className="font-mono" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="41.90.12.10" />
            </>
          )}
        </div>
        <Button disabled={!ready || assign.isPending} onClick={() => assign.mutate()}>
          {assign.isPending ? "Saving…" : mode === "remove" ? "Remove" : "Assign"}
        </Button>
      </div>
      {mode === "auto" && statics.length === 0 && <p className="mt-2 text-xs text-muted-foreground">Add a block for customer static IPs first, or type an address.</p>}
    </section>
  );
}

function PoolDialog({ pool, onClose }: { pool: IpPool | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({
    name: pool?.name ?? "",
    cidr: pool?.cidr ?? "",
    gateway: pool?.gateway ?? "",
    purpose: pool?.purpose ?? ("customer_static" as IpPoolPurpose),
    reserved: (pool?.reserved ?? []).join(", "),
    notes: pool?.notes ?? "",
  });
  const body = (): IpPoolInput => ({
    name: v.name,
    cidr: v.cidr,
    gateway: v.gateway.trim() || null,
    purpose: v.purpose,
    reserved: v.reserved.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
    notes: v.notes.trim() || null,
  });
  const done = (title: string) => {
    toast({ title });
    void qc.invalidateQueries({ queryKey: ["ip-pools"] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => (pool ? ipamApi.update(pool.id, body()) : ipamApi.create(body())),
    onSuccess: () => done(pool ? "Block saved" : "Block added"),
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: () => ipamApi.remove(pool!.id),
    onSuccess: () => done("Block removed. Customers keep their addresses."),
    onError: (e) => toast({ title: "Couldn't remove", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{pool ? "Edit IP block" : "Add an IP block"}</DialogTitle>
          <DialogDescription>IPv4, between /16 and /30. The network and broadcast addresses are left out automatically.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Name</Label>
              <Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Public statics – Safaricom" />
            </div>
            <div className="grid gap-1.5">
              <Label>Block</Label>
              <Input className="font-mono" value={v.cidr} onChange={(e) => setV({ ...v, cidr: e.target.value })} placeholder="41.90.12.0/26" />
            </div>
            <div className="grid gap-1.5">
              <Label>Gateway (optional)</Label>
              <Input className="font-mono" value={v.gateway} onChange={(e) => setV({ ...v, gateway: e.target.value })} placeholder="41.90.12.1" />
            </div>
            <div className="grid gap-1.5">
              <Label>Used for</Label>
              <Select value={v.purpose} onValueChange={(p) => setV({ ...v, purpose: p as IpPoolPurpose })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(PURPOSE) as IpPoolPurpose[]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {PURPOSE[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label>Never hand out (optional)</Label>
            <Input className="font-mono" value={v.reserved} onChange={(e) => setV({ ...v, reserved: e.target.value })} placeholder="41.90.12.2, 41.90.12.3" />
            <p className="text-xs text-muted-foreground">Addresses your routers and switches use. Separate with commas.</p>
          </div>
          <div className="grid gap-1.5">
            <Label>Notes (optional)</Label>
            <Textarea rows={2} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />
          </div>
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {pool ? (
            <Button variant="ghost" className="text-danger" disabled={del.isPending} onClick={() => del.mutate()}>
              <Trash2 className="mr-1 h-4 w-4" /> Remove block
            </Button>
          ) : (
            <span />
          )}
          <Button disabled={save.isPending || v.name.trim().length < 2 || !v.cidr.trim()} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
