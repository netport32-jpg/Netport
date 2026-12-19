import { useEffect, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, History, ListFilter, Tag, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Money } from "@/components/ui/money";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { adminApi, type PlanChangeRow, type PlanOverrides } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { packageFacts, validityOf, validityShort } from "@/lib/packages";
import { toast } from "@/hooks/use-toast";
import type { PackageChannel } from "@/lib/types";

const TAG_RE = /^[a-z0-9][a-z0-9 _-]{0,39}$/;
const MODE_LABEL: Record<PlanChangeRow["mode"], string> = {
  start_now: "Started",
  renewal: "Renewed",
  upgrade_now: "Upgraded now",
  scheduled: "Booked for renewal",
  restart_now: "Switched, new period",
};

/**
 * Package targeting for one customer (§21): tags used by segment packages, per-customer
 * show-only / hide lists, a preview of exactly what they see, and their package history (§27).
 */
export function CustomerPackagesPanel({ customerId, tags, canEdit, canManagePlans }: { customerId: string; tags: string[]; canEdit: boolean; canManagePlans: boolean }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [overridesOpen, setOverridesOpen] = useState(false);

  const saveTags = useMutation({
    mutationFn: (next: string[]) => adminApi.updateCustomer(customerId, { tags: next }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] }),
    onError: (e) => toast({ title: "Couldn't save tags", description: errorMessage(e), variant: "destructive" }),
  });
  const addTag = () => {
    const t = draft.trim().toLowerCase();
    if (!t) return;
    if (!TAG_RE.test(t)) return toast({ title: "Use letters, numbers, spaces, - and _", variant: "destructive" });
    if (tags.length >= 20) return toast({ title: "Up to 20 tags", variant: "destructive" });
    setDraft("");
    if (!tags.includes(t)) saveTags.mutate([...tags, t]);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addTag();
    }
  };

  const { data: changes = [] } = useQuery({ queryKey: ["admin", "customer", customerId, "plan-changes"], queryFn: () => adminApi.planChanges(customerId) });

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Packages</h2>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setPreviewOpen(true)}>
            <Eye className="mr-1 h-3.5 w-3.5" /> View as customer
          </Button>
          {canEdit && canManagePlans && (
            <Button size="sm" variant="outline" onClick={() => setOverridesOpen(true)}>
              <ListFilter className="mr-1 h-3.5 w-3.5" /> Choose packages
            </Button>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <p className="flex items-center gap-1.5 text-sm font-medium"><Tag className="h-3.5 w-3.5" /> Tags</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {tags.length === 0 && !canEdit && <span className="text-sm text-muted-foreground">None</span>}
          {tags.map((t) => (
            <span key={t} className="inline-flex items-center gap-1 rounded-md bg-primary-soft px-2 py-0.5 text-xs text-primary">
              {t}
              {canEdit && (
                <button type="button" aria-label={`Remove tag ${t}`} onClick={() => saveTags.mutate(tags.filter((x) => x !== t))} disabled={saveTags.isPending}>
                  <X className="h-3 w-3" />
                </button>
              )}
            </span>
          ))}
          {canEdit && (
            <Input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} onBlur={addTag} placeholder="Add tag…" className="h-7 w-32 text-xs" aria-label="Add tag" />
          )}
        </div>
        <p className="text-xs text-muted-foreground">Packages set to "Selected customers" can target tags such as vip or an estate name.</p>
      </div>

      <div className="mt-5">
        <p className="mb-2 flex items-center gap-1.5 text-sm font-medium"><History className="h-3.5 w-3.5" /> Package history</p>
        {changes.length === 0 ? (
          <p className="text-sm text-muted-foreground">No package changes yet.</p>
        ) : (
          <ol className="space-y-1.5">
            {changes.slice(0, 12).map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm">
                <span>
                  {c.from && c.from.id !== c.to.id ? <>{c.from.name ?? "—"} → </> : null}
                  <span className="font-medium">{c.to.name ?? "—"}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{MODE_LABEL[c.mode]}{c.status !== "applied" ? ` · ${c.status}` : ""}</span>
                </span>
                <span className="text-xs text-muted-foreground num">
                  {formatDate(c.appliedAt ?? c.effectiveAt)} · <Money amount={c.amount} />
                  {c.credit > 0 && <> (credit <Money amount={c.credit} />)</>}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>

      {previewOpen && <CataloguePreview customerId={customerId} onClose={() => setPreviewOpen(false)} />}
      {overridesOpen && <OverridesDialog customerId={customerId} onClose={() => setOverridesOpen(false)} />}
    </section>
  );
}

function CataloguePreview({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const [channel, setChannel] = useState<PackageChannel>("app");
  const { data = [], isLoading } = useQuery({ queryKey: ["admin", "customer", customerId, "catalog", channel], queryFn: () => adminApi.customerCatalog(customerId, channel) });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>What this customer sees</DialogTitle>
          <DialogDescription>Exactly the packages they can buy, with every visibility rule applied.</DialogDescription>
        </DialogHeader>
        <ToggleGroup type="single" value={channel} onValueChange={(v) => v && setChannel(v as PackageChannel)} className="justify-start">
          <ToggleGroupItem value="app">Customer app</ToggleGroupItem>
          <ToggleGroupItem value="portal">Wi-Fi portal</ToggleGroupItem>
          <ToggleGroupItem value="reseller">Agents</ToggleGroupItem>
        </ToggleGroup>
        <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
          {isLoading && <li className="text-sm text-muted-foreground">Loading…</li>}
          {!isLoading && data.length === 0 && <li className="text-sm text-muted-foreground">Nothing on sale for them here.</li>}
          {data.map((p) => (
            <li key={p.id} className="flex items-center justify-between rounded-md border border-border px-3 py-2">
              <div>
                <p className="text-sm font-medium">
                  {p.name} {p.isCurrent && <span className="ml-1 rounded bg-primary-soft px-1.5 text-[10px] font-semibold uppercase text-primary">Current</span>}
                </p>
                <p className="text-xs text-muted-foreground">{packageFacts(p).join(" · ")}</p>
              </div>
              <p className="text-sm font-semibold"><Money amount={p.price} /><span className="text-xs font-normal text-muted-foreground">/{validityShort(validityOf(p))}</span></p>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function OverridesDialog({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: plans = [] } = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans });
  const { data: saved } = useQuery({ queryKey: ["admin", "customer", customerId, "overrides"], queryFn: () => adminApi.planOverrides(customerId) });
  const [o, setO] = useState<PlanOverrides | null>(null);
  useEffect(() => {
    if (saved && !o) setO(saved);
  }, [saved, o]);
  const mode: "all" | "only" = o?.only.length ? "only" : "all";

  const save = useMutation({
    mutationFn: (next: PlanOverrides) => adminApi.setPlanOverrides(customerId, next),
    onSuccess: () => {
      toast({ title: "Packages updated for this customer" });
      qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
      onClose();
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const active = plans.filter((p) => p.isActive);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Packages for this customer</DialogTitle>
          <DialogDescription>Overrides every other rule. Their current package always stays renewable.</DialogDescription>
        </DialogHeader>
        {o && (
          <div className="space-y-3">
            <ToggleGroup
              type="single"
              value={mode}
              onValueChange={(v) => v && setO(v === "all" ? { only: [], hide: o.hide } : { only: o.only.length ? o.only : active.slice(0, 1).map((p) => p.id), hide: [] })}
              className="justify-start"
            >
              <ToggleGroupItem value="all">Normal list, hide some</ToggleGroupItem>
              <ToggleGroupItem value="only">Only these</ToggleGroupItem>
            </ToggleGroup>
            <ul className="max-h-[45vh] space-y-1 overflow-y-auto">
              {active.map((p) => {
                const checked = mode === "only" ? o.only.includes(p.id) : o.hide.includes(p.id);
                return (
                  <li key={p.id}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
                      <Checkbox checked={checked} onCheckedChange={() => setO(mode === "only" ? { ...o, only: flip(o.only, p.id) } : { ...o, hide: flip(o.hide, p.id) })} />
                      <span className="flex-1">{p.name}</span>
                      <span className="text-xs text-muted-foreground"><Money amount={p.price} /></span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-muted-foreground">{mode === "only" ? "Tick the packages they may buy." : "Tick packages to hide from them."}</p>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!o || save.isPending || (mode === "only" && !o.only.length)} onClick={() => o && save.mutate(o)}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
