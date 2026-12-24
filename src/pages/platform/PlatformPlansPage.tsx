import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { FEATURE_KEYS, FEATURE_LABELS, type FeatureKey } from "@/lib/s10-api";
import { platformApi } from "@/lib/platform-api";
import type { PlatformBillingModel, TenantPlan, UpdatePlatformPlanInput } from "@/lib/platform-types";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { BILLING_CBK_NOTE, BILLING_MODEL_LABELS, CURRENCY, TRIAL, formatKes, priceLine } from "@/config/pricing";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/** The catalogue stores "no limit" for customers as a million. */
const UNCAPPED = 1_000_000;

const capText = (n: number | null, one: string) => (n === null ? `no ${one} limit` : `${n} ${one}${n === 1 ? "" : "s"}`);
const capValue = (s: string) => (s.trim() === "" ? null : Math.max(1, Math.trunc(Number(s)) || 1));

export default function PlatformPlansPage() {
  const qc = useQueryClient();
  const [edit, setEdit] = useState<TenantPlan | null>(null);
  const { data: plans, isLoading, isError, error } = useQuery({
    queryKey: ["plat", "plans"],
    queryFn: platformApi.listPlans,
    staleTime: 5 * 60_000,
  });

  const save = useMutation({
    mutationFn: ({ id, patch }: { id: TenantPlan["id"]; patch: UpdatePlatformPlanInput }) =>
      platformApi.updatePlan(id, patch),
    onSuccess: (p) => {
      toast({ title: "Plan updated", description: `${p.name} saved. ISPs see it now, the website within a few minutes. Recorded in the audit log.` });
      qc.invalidateQueries({ queryKey: ["plat", "plans"] });
      qc.invalidateQueries({ queryKey: ["plat", "tenants"] });
      setEdit(null);
    },
    onError: (e) => toast({ title: "Could not save plan", description: errorMessage(e), variant: "destructive" }),
  });

  const standard = plans?.find((p) => p.id === "starter" && p.billingModel === "active_plus_hotspot");

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Prices</h1>
        <p className="text-sm text-muted-foreground">
          What ISPs pay NetPort, in {CURRENCY}. The website shows these prices too, and changes by itself. To agree a different price with one ISP,
          open that ISP's page.
        </p>
      </header>

      <div className="rounded-xl border border-border/60 bg-card px-4 py-3 text-sm text-muted-foreground">
        Free trial: {TRIAL.summary}
      </div>

      <div className="rounded-xl border border-warning/30 bg-warning-soft/40 px-4 py-3 text-sm text-foreground">
        <p className="font-medium">Where customers' money goes</p>
        <p className="mt-1 text-muted-foreground">{BILLING_CBK_NOTE}</p>
      </div>

      {standard && <StandardPrices key={`${standard.pricePerMonth}-${standard.percentBps}-${standard.minimumKes}`} plan={standard} saving={save.isPending} onSave={(patch) => save.mutate({ id: standard.id, patch })} />}

      <h2 className="text-base font-semibold">Limits and features</h2>
      <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {isLoading ? (
          Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-72 rounded-xl" />)
        ) : isError ? (
          <p className="text-sm text-destructive">{errorMessage(error)}</p>
        ) : plans?.length === 0 ? (
          <EmptyState
            title="No plans"
            description="The database has no plans. Run the migrations, then reload."
          />
        ) : plans?.filter((p) => p.isActive || p.id === "enterprise").map((p) => (
            <div key={p.id} className="flex flex-col rounded-xl border border-border/60 bg-card p-4">
              <h3 className="text-base font-semibold">{p.name}</h3>
              <p className="text-sm text-muted-foreground">{p.id === "enterprise" ? "For ISPs you agree a price with" : "Every ISP starts here"}</p>
              <p className="mt-2 font-semibold">{priceLine(p)}</p>
              {p.volumeFrom != null && p.volumeRateKes != null && (
                <p className="mt-1 text-sm text-muted-foreground">
                  {formatKes(p.volumeRateKes)} each above {p.volumeFrom.toLocaleString("en-KE")} customers
                </p>
              )}
              <p className="mt-2 text-sm text-muted-foreground">
                {p.customerCap >= UNCAPPED ? "No customer limit" : `Up to ${p.customerCap.toLocaleString("en-KE")} active customers`}; {capText(p.routerLimit, "router")},{" "}
                {capText(p.staffLimit, "staff seat")}, {capText(p.siteLimit, "site")}
              </p>
              <ul className="mt-4 flex-1 space-y-1.5 text-sm">
                {p.features.map((f) => (
                  <li key={f} className="flex items-start gap-2">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
              <Button variant="outline" size="sm" className="mt-4" onClick={() => setEdit(p)}>
                <Pencil className="mr-1 h-3.5 w-3.5" /> Edit plan
              </Button>
            </div>
          ))}
      </section>

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit {edit?.name}</DialogTitle>
          </DialogHeader>
          {edit ? (
            <PlanEditForm
              key={edit.id}
              plan={edit}
              loading={save.isPending}
              onSave={(patch) => save.mutate({ id: edit.id, patch })}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The three numbers the website and every ISP's bill use. */
function StandardPrices({ plan, saving, onSave }: { plan: TenantPlan; saving: boolean; onSave: (patch: UpdatePlatformPlanInput) => void }) {
  const [pct, setPct] = useState(String(plan.percentBps / 100));
  const [rate, setRate] = useState(String(plan.pricePerMonth));
  const [min, setMin] = useState(String(plan.minimumKes));
  const next = { percentBps: Math.round(Number(pct) * 100), pricePerMonth: Number(rate), minimumKes: Number(min) };
  const whole = (n: number) => Number.isInteger(n) && n >= 0;
  const valid = [pct, rate, min].every((v) => v.trim() !== "") && next.percentBps >= 0 && next.percentBps <= 10_000 && whole(next.pricePerMonth) && whole(next.minimumKes);
  const changed = next.percentBps !== plan.percentBps || next.pricePerMonth !== plan.pricePerMonth || next.minimumKes !== plan.minimumKes;
  const dearer = next.percentBps > plan.percentBps || next.pricePerMonth > plan.pricePerMonth || next.minimumKes > plan.minimumKes;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Standard prices</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && changed) onSave(next);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="price-hotspot">Hotspot: % of sales</Label>
              <Input id="price-hotspot" type="number" min={0} max={100} step="0.1" value={pct} onChange={(e) => setPct(e.target.value)} />
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="price-pppoe">PPPoE: KES per active user a month</Label>
              <Input id="price-pppoe" type="number" min={0} step={1} value={rate} onChange={(e) => setRate(e.target.value)} />
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="price-min">Least a month costs (KES)</Label>
              <Input id="price-min" type="number" min={0} step={1} value={min} onChange={(e) => setMin(e.target.value)} />
              <p className="text-xs text-muted-foreground">Not shown on the price cards. ISPs see it in Billing and in the terms.</p>
            </div>
          </div>
          {!valid && <p className="text-sm text-danger">Use whole shillings, and a percentage from 0 to 100.</p>}
          {valid && dearer && (
            <p className="text-sm text-warning">
              The terms promise ISPs at least 30 days' notice before a price goes up. A new price counts from each ISP's very next bill, so tell them first.
            </p>
          )}
          <Button type="submit" disabled={!valid || !changed || saving}>
            {saving ? "Saving…" : "Save prices"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function PlanEditForm({
  plan,
  loading,
  onSave,
}: {
  plan: TenantPlan;
  loading: boolean;
  onSave: (patch: UpdatePlatformPlanInput) => void;
}) {
  const [model, setModel] = useState<PlatformBillingModel>(plan.billingModel);
  const [rate, setRate] = useState(String(plan.pricePerMonth));
  const [pct, setPct] = useState(String(plan.percentBps / 100));
  const [min, setMin] = useState(String(plan.minimumKes));
  const [volFrom, setVolFrom] = useState(String(plan.volumeFrom ?? ""));
  const [volRate, setVolRate] = useState(String(plan.volumeRateKes ?? ""));
  const [cap, setCap] = useState(plan.customerCap >= UNCAPPED ? "" : String(plan.customerCap));
  const percent = model === "percent_of_collections" || model === "active_plus_hotspot";
  const halfVolume = model === "active_plus_hotspot" && (volFrom.trim() === "") !== (volRate.trim() === "");
  const [caps, setCaps] = useState({ routerLimit: String(plan.routerLimit ?? ""), staffLimit: String(plan.staffLimit ?? ""), siteLimit: String(plan.siteLimit ?? "") });
  const [features, setFeatures] = useState<FeatureKey[]>(plan.featureKeys);

  return (
    <>
      <div className="grid gap-3">
        <div className="grid gap-1.5">
          <Label>Billing model</Label>
          <Select value={model} onValueChange={(v) => setModel(v as PlatformBillingModel)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(BILLING_MODEL_LABELS) as PlatformBillingModel[]).map((m) => (
                <SelectItem key={m} value={m}>{BILLING_MODEL_LABELS[m]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {model !== "percent_of_collections" && (
            <div className="grid gap-1.5">
              <Label htmlFor="plan-rate">{model === "flat_monthly" ? "KES a month" : model === "active_plus_hotspot" ? "KES per PPPoE customer" : "KES per active customer"}</Label>
              <Input id="plan-rate" type="number" min={0} value={rate} onChange={(e) => setRate(e.target.value)} />
            </div>
          )}
          {percent && (
            <div className="grid gap-1.5">
              <Label htmlFor="plan-pct">{model === "active_plus_hotspot" ? "% of hotspot sales" : "% of collections"}</Label>
              <Input id="plan-pct" type="number" min={0} max={100} step="0.1" value={pct} onChange={(e) => setPct(e.target.value)} />
            </div>
          )}
          {model === "active_plus_hotspot" && (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="plan-min">Minimum a month (KES)</Label>
                <Input id="plan-min" type="number" min={0} value={min} onChange={(e) => setMin(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="plan-vol-from">Above customers</Label>
                  <Input id="plan-vol-from" type="number" min={1} placeholder="Off" value={volFrom} onChange={(e) => setVolFrom(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="plan-vol-rate">KES each</Label>
                  <Input id="plan-vol-rate" type="number" min={0} placeholder="Off" value={volRate} onChange={(e) => setVolRate(e.target.value)} />
                </div>
              </div>
            </>
          )}
        </div>
        {halfVolume && <p className="text-sm text-danger">Fill in both volume boxes, or leave both empty.</p>}
        <div className="grid gap-1.5">
          <Label htmlFor="plan-cap">Active customers</Label>
          <Input id="plan-cap" type="number" min={1} placeholder="No limit" value={cap} onChange={(e) => setCap(e.target.value)} />
        </div>
        <div className="grid grid-cols-3 gap-3">
          {([["routerLimit", "Routers"], ["staffLimit", "Staff seats"], ["siteLimit", "Sites"]] as const).map(([k, label]) => (
            <div key={k} className="grid gap-1.5">
              <Label htmlFor={`plan-${k}`}>{label}</Label>
              <Input id={`plan-${k}`} type="number" min={1} placeholder="No limit" value={caps[k]} onChange={(e) => setCaps((s) => ({ ...s, [k]: e.target.value }))} />
            </div>
          ))}
        </div>
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium">Included features</legend>
          {FEATURE_KEYS.map((k) => (
            <div key={k} className="flex items-center gap-2">
              <Checkbox id={`plan-f-${k}`} checked={features.includes(k)} onCheckedChange={(on) => setFeatures((s) => (on ? [...s, k] : s.filter((x) => x !== k)))} />
              <Label htmlFor={`plan-f-${k}`} className="font-normal">{FEATURE_LABELS[k]}</Label>
            </div>
          ))}
        </fieldset>
        <p className="text-xs text-muted-foreground">Changes apply to every ISP on this plan. Taking a feature away never turns off what customers already use.</p>
      </div>
      <DialogFooter>
        <Button
          disabled={loading || halfVolume}
          onClick={() =>
            onSave({
              billingModel: model,
              pricePerMonth: Number(rate) || 0,
              percentBps: Math.round((Number(pct) || 0) * 100),
              minimumKes: Math.round(Number(min) || 0),
              volumeFrom: volFrom.trim() === "" ? null : Math.max(1, Math.trunc(Number(volFrom)) || 1),
              volumeRateKes: volRate.trim() === "" ? null : Math.max(0, Math.trunc(Number(volRate)) || 0),
              customerCap: capValue(cap) ?? UNCAPPED,
              routerLimit: capValue(caps.routerLimit),
              staffLimit: capValue(caps.staffLimit),
              siteLimit: capValue(caps.siteLimit),
              featureKeys: features,
            })
          }
        >
          {loading ? "Saving…" : "Save plan"}
        </Button>
      </DialogFooter>
    </>
  );
}
