import { useEffect, useState, type ReactNode } from "react";
import { useForm, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { adminApi, type PlanInput } from "@/lib/admin-api";
import {
  VALIDITY_UNITS,
  VISIBILITY_LABEL,
  packageFormFrom,
  packageFormSchema,
  packagePayload,
  type PackageForm,
  type PackageFormValues,
} from "@/lib/packages";
import type { PackageChannel, PackageVisibility, Plan } from "@/lib/types";
import { AllowlistPicker, type AllowlistEntry } from "./AllowlistPicker";

const CHANNELS: { id: PackageChannel; label: string; hint: string }[] = [
  { id: "portal", label: "Wi-Fi portal", hint: "Login page on your routers" },
  { id: "app", label: "Customer app", hint: "Subscribers renewing or switching" },
  { id: "reseller", label: "Agents", hint: "Agents and resellers selling for you" },
];
const VISIBILITY_HINT: Record<PackageVisibility, string> = {
  public: "Anyone in the channels you pick.",
  segment: "Customers matching the rules below.",
  allowlist: "Only the customers you name (custom quotes).",
  hidden: "Nobody can buy it; staff can still assign it.",
  grandfathered: "Current holders keep renewing; nobody new can buy it.",
};
const STATUSES = ["pending", "active", "expired", "suspended"] as const;
const TABS: Record<string, FieldPath<PackageForm>[]> = {
  basics: ["name", "price", "validityValue", "description", "features", "badge"],
  speed: ["speedMbps", "uploadMbps", "burstDown", "capGb", "fupMbps", "windowEnd", "deviceLimit"],
  audience: ["visibleOn", "ruleTags"],
};

export interface PackageEditorResult {
  payload: PlanInput;
  allowlist: string[] | null;
}

/** Create / edit a package in three steps: what it is, how fast and how much, who can buy it. */
export function PackageEditor({ plan, saving, onCancel, onSave }: { plan: Plan | null; saving: boolean; onCancel: () => void; onSave: (r: PackageEditorResult) => void }) {
  const form = useForm<PackageForm, unknown, PackageFormValues>({ resolver: zodResolver(packageFormSchema), defaultValues: packageFormFrom(plan) });
  const [tab, setTab] = useState("basics");
  const [allowlist, setAllowlist] = useState<AllowlistEntry[] | null>(null);
  const { register, watch, setValue, formState } = form;
  const errors = formState.errors;
  const v = watch();

  const { data: savedAllowlist } = useQuery({
    queryKey: ["admin", "plans", plan?.id, "allowlist"],
    queryFn: () => adminApi.planAllowlist(plan!.id),
    enabled: !!plan && v.visibility === "allowlist",
  });
  useEffect(() => {
    if (savedAllowlist && allowlist === null) setAllowlist(savedAllowlist);
  }, [savedAllowlist, allowlist]);

  const submit = form.handleSubmit(
    (d) => onSave({ payload: packagePayload(d), allowlist: d.visibility === "allowlist" && allowlist ? allowlist.map((a) => a.id) : null }),
    // Jump to the first tab holding an error so it is never hidden behind another tab.
    (errs) => setTab(Object.keys(TABS).find((t) => TABS[t].some((f) => f in errs)) ?? tab),
  );
  const toggle = <T extends string>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  const err = (name: keyof typeof errors) => {
    const e = errors[name];
    return e?.message ? <p className="text-xs text-danger">{String(e.message)}</p> : null;
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="basics">Package</TabsTrigger>
          <TabsTrigger value="speed">Speed &amp; data</TabsTrigger>
          <TabsTrigger value="audience">Who can buy</TabsTrigger>
        </TabsList>

        <TabsContent value="basics" className="space-y-3 pt-2">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name" className="col-span-2">
              <Input {...register("name")} placeholder="Home 10" />
              {err("name")}
            </Field>
            <Field label="Service type">
              <Select value={v.kind} onValueChange={(k) => setValue("kind", k as PackageForm["kind"], { shouldDirty: true })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="pppoe">PPPoE (home / office)</SelectItem>
                  <SelectItem value="hotspot">Hotspot (vouchers, Wi-Fi)</SelectItem>
                  <SelectItem value="static">Static IP</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field label="Price (KES)">
              <Input type="number" inputMode="numeric" {...register("price")} />
              {err("price")}
            </Field>
            <Field label="Lasts for" className="col-span-2">
              <div className="flex gap-2">
                <Input type="number" inputMode="numeric" className="w-24" {...register("validityValue")} aria-label="Validity amount" />
                <Select value={v.validityUnit} onValueChange={(u) => setValue("validityUnit", u as PackageForm["validityUnit"], { shouldDirty: true })}>
                  <SelectTrigger className="flex-1" aria-label="Validity unit"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {VALIDITY_UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground">Months follow the calendar (31 Jan → 28 Feb). Hourly and hotspot packages always end on time, even at night.</p>
              {err("validityValue")}
            </Field>
          </div>
          <Field label="Description">
            <Input {...register("description")} placeholder="Good for streaming on 2–3 devices" />
          </Field>
          <Field label="Features" hint="comma-separated">
            <Textarea rows={2} {...register("features")} placeholder="HD streaming, 24/7 support" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Badge" hint="optional">
              <Input {...register("badge")} placeholder="Best value" maxLength={20} />
            </Field>
            <Field label="Router profile" hint="API mode">
              <Input {...register("serviceProfile")} placeholder="home-10m" className="font-mono" />
            </Field>
          </div>
          <Toggle label="Popular" hint="Highlight in the portal and app." checked={!!v.isPopular} onChange={(c) => setValue("isPopular", c, { shouldDirty: true })} />
          <Toggle label="On sale" hint="Off: nobody can buy it; existing holders are not affected." checked={!!v.isActive} onChange={(c) => setValue("isActive", c, { shouldDirty: true })} />
        </TabsContent>

        <TabsContent value="speed" className="space-y-3 pt-2">
          <div className="grid grid-cols-3 gap-3">
            <Field label="Download (Mbps)">
              <Input type="number" inputMode="numeric" {...register("speedMbps")} />
              {err("speedMbps")}
            </Field>
            <Field label="Upload (Mbps)" hint="blank = same">
              <Input type="number" inputMode="numeric" {...register("uploadMbps")} placeholder={String(v.speedMbps)} />
              {err("uploadMbps")}
            </Field>
            <Field label="Devices">
              <Input type="number" inputMode="numeric" {...register("deviceLimit")} />
              {err("deviceLimit")}
            </Field>
          </div>

          <Section title="Burst" hint="Short bursts above the normal speed (page loads feel faster)." on={!!v.burstOn} onToggle={(c) => setValue("burstOn", c, { shouldDirty: true })}>
            <div className="grid grid-cols-4 gap-2">
              <Field label="Down"><Input type="number" {...register("burstDown")} /></Field>
              <Field label="Up"><Input type="number" {...register("burstUp")} /></Field>
              <Field label="Below %"><Input type="number" {...register("burstThreshold")} /></Field>
              <Field label="Seconds"><Input type="number" {...register("burstSeconds")} /></Field>
            </div>
            {err("burstDown")}
          </Section>

          <div className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3">
            <Field label="Data cap (GB)" hint="blank = unlimited">
              <Input type="number" step="0.1" {...register("capGb")} />
              {err("capGb")}
            </Field>
            <Field label="After the cap (Mbps)" hint="blank = pay page">
              <Input type="number" {...register("fupMbps")} disabled={!v.capGb} />
              {err("fupMbps")}
            </Field>
          </div>

          <Section title="Time window" hint="Only works between these times (ISP timezone), e.g. night bundles." on={!!v.windowOn} onToggle={(c) => setValue("windowOn", c, { shouldDirty: true })}>
            <div className="grid grid-cols-2 gap-2">
              <Field label="From"><Input type="time" {...register("windowStart")} /></Field>
              <Field label="Until"><Input type="time" {...register("windowEnd")} /></Field>
            </div>
            {err("windowEnd")}
          </Section>
        </TabsContent>

        <TabsContent value="audience" className="space-y-3 pt-2">
          <Field label="Who can buy it">
            <Select value={v.visibility} onValueChange={(x) => setValue("visibility", x as PackageVisibility, { shouldDirty: true, shouldValidate: formState.isSubmitted })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(VISIBILITY_LABEL) as PackageVisibility[]).map((k) => <SelectItem key={k} value={k}>{VISIBILITY_LABEL[k]}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{VISIBILITY_HINT[v.visibility]}</p>
          </Field>

          {v.visibility !== "hidden" && v.visibility !== "grandfathered" && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Sold in</legend>
              {CHANNELS.map((c) => (
                <label key={c.id} className="flex cursor-pointer items-start gap-2 text-sm">
                  <Checkbox checked={v.visibleOn.includes(c.id)} onCheckedChange={() => setValue("visibleOn", toggle(v.visibleOn, c.id), { shouldDirty: true })} className="mt-0.5" />
                  <span>{c.label} <span className="text-xs text-muted-foreground">— {c.hint}</span></span>
                </label>
              ))}
              {err("visibleOn")}
            </fieldset>
          )}

          {v.visibility === "segment" && (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">Every rule you fill in must match.</p>
              <Field label="Customer tags" hint="any of, comma-separated">
                <Input {...register("ruleTags")} placeholder="vip, estate-a" />
                {err("ruleTags")}
              </Field>
              <fieldset className="space-y-1.5">
                <legend className="text-sm font-medium">Account status</legend>
                <div className="flex flex-wrap gap-3">
                  {STATUSES.map((s) => (
                    <label key={s} className="flex cursor-pointer items-center gap-1.5 text-sm capitalize">
                      <Checkbox checked={v.ruleStatuses.includes(s)} onCheckedChange={() => setValue("ruleStatuses", toggle(v.ruleStatuses, s), { shouldDirty: true })} />
                      {s}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field label="Customer for at least (days)">
                <Input type="number" {...register("ruleMinTenureDays")} className="w-32" />
              </Field>
            </div>
          )}

          {v.visibility === "allowlist" && (
            <Field label="Customers who may buy it">
              <AllowlistPicker value={allowlist ?? []} onChange={setAllowlist} />
            </Field>
          )}
          <p className="text-xs text-muted-foreground">Customers always keep renewing the package they are on, even when it is hidden from others.</p>
        </TabsContent>
      </Tabs>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={saving}>{saving ? "Saving…" : plan ? "Save changes" : "Create package"}</Button>
      </DialogFooter>
    </form>
  );
}

function Field({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`space-y-1.5 ${className ?? ""}`}>
      <Label>
        {label} {hint && <span className="text-xs font-normal text-muted-foreground">({hint})</span>}
      </Label>
      {children}
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (c: boolean) => void }) {
  return (
    <div className="flex items-center justify-between rounded-lg border border-border bg-surface-sunken p-3">
      <div>
        <Label>{label}</Label>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

function Section({ title, hint, on, onToggle, children }: { title: string; hint: string; on: boolean; onToggle: (c: boolean) => void; children: ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between">
        <div>
          <Label>{title}</Label>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        <Switch checked={on} onCheckedChange={onToggle} aria-label={title} />
      </div>
      {on && children}
    </div>
  );
}
