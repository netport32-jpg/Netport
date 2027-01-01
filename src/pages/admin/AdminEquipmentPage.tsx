import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { CollectionsSection } from "@/components/admin/equipment/CollectionsSection";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import { adminApi } from "@/lib/admin-api";
import { opsApi } from "@/lib/ops-api";
import { routerApi } from "@/lib/router-api";
import { formatKes } from "@/config/pricing";
import {
  EQUIPMENT_LABELS,
  EQUIPMENT_STATUS_LABELS,
  infraApi,
  type EquipmentInput,
  type EquipmentItem,
  type EquipmentKind,
  type EquipmentStatus,
} from "@/lib/infra-api";
import { cn } from "@/lib/utils";

const STATUS_ORDER: EquipmentStatus[] = ["in_stock", "with_technician", "installed", "faulty", "retired"];

/** Network → Equipment: what the ISP owns, where each item is, and what it's worth. */
export default function AdminEquipmentPage() {
  const { can } = useAdminPermissions();
  const canManage = can("equipment.manage");
  const [params, setParams] = useSearchParams();
  const collecting = params.get("tab") === "collect";
  const [status, setStatus] = useState<EquipmentStatus | "">("");
  const [kind, setKind] = useState<EquipmentKind | "">("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<EquipmentItem | "new" | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["equipment", status, kind, q],
    queryFn: () => infraApi.equipment({ status: status || undefined, kind: kind || undefined, search: q || undefined }),
    placeholderData: (p) => p,
    enabled: !collecting,
  });
  const s = data?.summary ?? {};

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Equipment</h1>
          <p className="text-sm text-muted-foreground">Routers, ONUs, radios and cable you own: in the store, with a technician, or installed at a customer or site.</p>
        </div>
        {canManage && !collecting && <Button onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" aria-hidden />Add equipment</Button>}
      </header>

      <div className="flex gap-2" role="group" aria-label="Show">
        <Button size="sm" variant={collecting ? "outline" : "default"} aria-pressed={!collecting} onClick={() => setParams({})}>All equipment</Button>
        <Button size="sm" variant={collecting ? "default" : "outline"} aria-pressed={collecting} onClick={() => setParams({ tab: "collect" })}>To collect</Button>
      </div>
      {collecting ? <CollectionsSection /> : <>

      <section className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5" aria-label="Summary">
        {STATUS_ORDER.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={status === k}
            onClick={() => setStatus(status === k ? "" : k)}
            className={cn("rounded-xl border bg-card p-3 text-left", status === k ? "border-primary ring-1 ring-primary" : "border-border hover:bg-muted/50")}
          >
            <p className="text-sm text-muted-foreground">{EQUIPMENT_STATUS_LABELS[k]}</p>
            <p className="text-xl font-semibold tabular-nums">{s[k]?.count ?? 0}</p>
            {!!s[k]?.valueKes && <p className="text-xs text-muted-foreground">{formatKes(s[k]!.valueKes)}</p>}
          </button>
        ))}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Type" className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={kind} onChange={(e) => setKind(e.target.value as EquipmentKind | "")}>
          <option value="">All types</option>
          {Object.entries(EQUIPMENT_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <form className="ml-auto flex gap-2" onSubmit={(e) => (e.preventDefault(), setQ(search.trim()))}>
          <Input aria-label="Search equipment" placeholder="Model, serial, MAC or customer" value={search} onChange={(e) => setSearch(e.target.value)} className="w-64" />
          <Button type="submit" variant="outline"><Search className="h-4 w-4" aria-hidden /><span className="sr-only">Search</span></Button>
        </form>
      </div>

      {error && <p className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{errorMessage(error)}</p>}
      {isLoading ? (
        <Skeleton className="h-80 w-full rounded-xl" />
      ) : !data?.data.length ? (
        <EmptyState title={q || status || kind ? "Nothing matches" : "No equipment yet"} description={q || status || kind ? "Try another filter." : "Add the routers and ONUs in your store, so you always know where each one is."} />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Item</th>
                <th className="px-4 py-2.5 font-medium">Serial / MAC</th>
                <th className="px-4 py-2.5 font-medium">Where it is</th>
                <th className="px-4 py-2.5 text-right font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {data.data.map((e) => (
                <tr key={e.id} className={cn("border-b border-border/60 last:border-0", canManage && "cursor-pointer hover:bg-muted/40")} onClick={() => canManage && setEditing(e)}>
                  <td className="px-4 py-3">
                    <span className="font-medium">{e.model}</span>
                    <div className="text-xs text-muted-foreground">{EQUIPMENT_LABELS[e.kind]}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{e.serial ?? "—"}{e.mac && <div className="text-muted-foreground">{e.mac}</div>}</td>
                  <td className="px-4 py-3">
                    {EQUIPMENT_STATUS_LABELS[e.status]}
                    <div className="text-xs text-muted-foreground">{e.customerName ?? e.siteName ?? e.staffName ?? ""}</div>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{e.costKes !== null ? formatKes(e.costKes) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </>}
      {editing && <ItemDialog item={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ItemDialog({ item, onClose }: { item: EquipmentItem | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<EquipmentInput>(
    item ?? { kind: "onu", model: "", serial: "", mac: "", status: "in_stock", customerId: null, siteId: null, staffId: null, costKes: null, notes: "" },
  );
  const [customerSearch, setCustomerSearch] = useState(item?.customerName ?? "");
  const set = <K extends keyof EquipmentInput>(k: K, v: EquipmentInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const customers = useQuery({ queryKey: ["equip-customers", customerSearch], queryFn: () => adminApi.listCustomers(customerSearch), enabled: f.status === "installed" && customerSearch.length >= 2 });
  const sites = useQuery({ queryKey: ["network", "sites"], queryFn: routerApi.listSites, staleTime: 300_000 });
  const staff = useQuery({ queryKey: ["staff-list"], queryFn: opsApi.listStaff, staleTime: 300_000, enabled: f.status === "with_technician" });

  const save = useMutation({
    mutationFn: () => {
      const body: EquipmentInput = {
        kind: f.kind,
        model: f.model?.trim(),
        serial: f.serial?.trim() || null,
        mac: f.mac?.trim() || null,
        status: f.status,
        customerId: f.status === "installed" ? f.customerId ?? null : null,
        siteId: f.status === "installed" ? f.siteId ?? null : null,
        staffId: f.status === "with_technician" ? f.staffId ?? null : null,
        costKes: f.costKes ?? null,
        notes: f.notes ?? "",
      };
      return item ? infraApi.updateItem(item.id, body) : infraApi.createItem(body);
    },
    onSuccess: () => (qc.invalidateQueries({ queryKey: ["equipment"] }), toast.success("Saved"), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: () => infraApi.deleteItem(item!.id),
    onSuccess: () => (qc.invalidateQueries({ queryKey: ["equipment"] }), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const sel = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{item ? item.model : "Add equipment"}</DialogTitle>
          <DialogDescription>Serial numbers must be unique, so the same device can't be recorded twice.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="eq-kind">Type</Label>
              <select id="eq-kind" className={sel} value={f.kind} onChange={(e) => set("kind", e.target.value as EquipmentKind)}>
                {Object.entries(EQUIPMENT_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eq-model">Model</Label>
              <Input id="eq-model" value={f.model ?? ""} onChange={(e) => set("model", e.target.value)} placeholder="Huawei HG8145V5" required maxLength={80} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eq-serial">Serial number</Label>
              <Input id="eq-serial" value={f.serial ?? ""} onChange={(e) => set("serial", e.target.value)} maxLength={80} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eq-mac">MAC address</Label>
              <Input id="eq-mac" value={f.mac ?? ""} onChange={(e) => set("mac", e.target.value)} placeholder="AA:BB:CC:DD:EE:FF" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eq-status">Where is it?</Label>
              <select id="eq-status" className={sel} value={f.status} onChange={(e) => set("status", e.target.value as EquipmentStatus)}>
                {STATUS_ORDER.map((k) => <option key={k} value={k}>{EQUIPMENT_STATUS_LABELS[k]}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="eq-cost">Cost (KES)</Label>
              <Input id="eq-cost" type="number" min={0} value={f.costKes ?? ""} onChange={(e) => set("costKes", e.target.value === "" ? null : Number(e.target.value))} />
            </div>
          </div>
          {f.status === "with_technician" && (
            <div className="space-y-1.5">
              <Label htmlFor="eq-staff">Technician</Label>
              <select id="eq-staff" className={sel} value={f.staffId ?? ""} onChange={(e) => set("staffId", e.target.value || null)} required>
                <option value="">Choose…</option>
                {(staff.data ?? []).filter((m) => m.status === "active").map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
              </select>
            </div>
          )}
          {f.status === "installed" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="eq-cust">At a customer</Label>
                <Input id="eq-cust" list="eq-cust-list" value={customerSearch} placeholder="Type a name or account" onChange={(e) => {
                  setCustomerSearch(e.target.value);
                  const match = customers.data?.find((c) => `${c.fullName} · ${c.accountNumber}` === e.target.value);
                  set("customerId", match?.id ?? null);
                }} />
                <datalist id="eq-cust-list">{(customers.data ?? []).map((c) => <option key={c.id} value={`${c.fullName} · ${c.accountNumber}`} />)}</datalist>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="eq-site">Or at a site</Label>
                <select id="eq-site" className={sel} value={f.siteId ?? ""} onChange={(e) => set("siteId", e.target.value || null)}>
                  <option value="">—</option>
                  {(sites.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
            </div>
          )}
          <div className="flex justify-between gap-2 pt-2">
            {item ? <Button type="button" variant="ghost" onClick={() => window.confirm("Delete this item from the register?") && del.mutate()}>Delete</Button> : <span />}
            <Button type="submit" disabled={save.isPending}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
