import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { adminApi, type CredentialPolicy, type ServicePolicies } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { SectionHeader } from "./SectionHeader";

const UPGRADE: Record<ServicePolicies["planChange"]["upgrade"], string> = {
  prorate_now: "Switch now, pay the difference for the days left",
  restart_now: "Switch now, start a new full period (unused days credited)",
  next_renewal: "Switch at the next renewal",
};
const DOWNGRADE: Record<ServicePolicies["planChange"]["downgrade"], string> = {
  next_renewal: "Switch at the next renewal (recommended)",
  restart_now: "Switch now, start a new period (unused days credited) — owner only",
};
const TOKENS = ["{prefix}", "{seq:4}", "{account}", "{phone}", "{phone_last6}", "{first_name}", "{site_code}", "{random:4}"];

/** How package changes are charged (§27) and how service usernames/passwords are made (§24). */
export function ServicePoliciesSection() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["admin", "service-policies"], queryFn: adminApi.servicePolicies });
  const [draft, setDraft] = useState<ServicePolicies | null>(null);
  useEffect(() => {
    if (data) setDraft(data);
  }, [data]);

  const save = useMutation({
    mutationFn: (p: ServicePolicies) => adminApi.setServicePolicies(p),
    onSuccess: (saved) => {
      qc.setQueryData(["admin", "service-policies"], saved);
      toast({ title: "Policies saved" });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });

  if (!draft) return null;
  const setUser = (type: "pppoe" | "hotspot", patch: Partial<CredentialPolicy>) =>
    setDraft({ ...draft, usernames: { ...draft.usernames, [type]: { ...draft.usernames[type], ...patch } } });
  const dirty = JSON.stringify(draft) !== JSON.stringify(data);

  return (
    <article className="space-y-6 rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="space-y-3">
        <SectionHeader icon={ArrowRightLeft} guide="packageChanges" title="Package changes" subtitle="What happens when a customer moves to a faster or cheaper package mid-period." />
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Upgrades</Label>
            <Select value={draft.planChange.upgrade} onValueChange={(v) => setDraft({ ...draft, planChange: { ...draft.planChange, upgrade: v as ServicePolicies["planChange"]["upgrade"] } })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(UPGRADE).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Downgrades</Label>
            <Select value={draft.planChange.downgrade} onValueChange={(v) => setDraft({ ...draft, planChange: { ...draft.planChange, downgrade: v as ServicePolicies["planChange"]["downgrade"] } })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(DOWNGRADE).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Customers never lose days they paid for: unused value becomes account credit.</p>
      </div>

      <div className="space-y-3">
        <SectionHeader icon={UserRound} guide="usernames" title="Usernames & passwords" subtitle="Used when you add a PPPoE or hotspot account without typing a username." />
        <div className="grid gap-4 lg:grid-cols-2">
          <PolicyEditor type="pppoe" title="PPPoE" policy={draft.usernames.pppoe} onChange={(p) => setUser("pppoe", p)} />
          <PolicyEditor type="hotspot" title="Hotspot" policy={draft.usernames.hotspot} onChange={(p) => setUser("hotspot", p)} />
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => data && setDraft(data)}>Reset</Button>
        <Button disabled={!dirty || save.isPending} onClick={() => save.mutate(draft)}>{save.isPending ? "Saving…" : "Save policies"}</Button>
      </div>
    </article>
  );
}

function PolicyEditor({ type, title, policy, onChange }: { type: "pppoe" | "hotspot"; title: string; policy: CredentialPolicy; onChange: (p: Partial<CredentialPolicy>) => void }) {
  const [debounced, setDebounced] = useState(policy);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(policy), 350);
    return () => window.clearTimeout(t);
  }, [policy]);
  // Server renders the samples so the preview can never disagree with real generation.
  const { data: preview, error } = useQuery({
    queryKey: ["admin", "username-preview", type, debounced],
    queryFn: () => adminApi.previewUsernames(type, debounced),
    retry: false,
    staleTime: 60_000,
  });

  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <p className="font-semibold">{title}</p>
      <div className="grid grid-cols-3 gap-2">
        <div className="col-span-2 space-y-1.5">
          <Label htmlFor={`${type}-pattern`}>Pattern</Label>
          <Input id={`${type}-pattern`} value={policy.pattern} onChange={(e) => onChange({ pattern: e.target.value })} className="font-mono" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${type}-prefix`}>Prefix</Label>
          <Input id={`${type}-prefix`} value={policy.prefix} onChange={(e) => onChange({ prefix: e.target.value })} className="font-mono" maxLength={12} />
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        {TOKENS.map((t) => (
          <button key={t} type="button" onClick={() => onChange({ pattern: policy.pattern + t })} className="rounded border border-border bg-surface-sunken px-1.5 py-0.5 font-mono text-[11px] hover:bg-accent">
            {t}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div className="col-span-2 space-y-1.5">
          <Label>Password</Label>
          <Select value={policy.passwordMode} onValueChange={(v) => onChange({ passwordMode: v as CredentialPolicy["passwordMode"] })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="numeric">Numbers only (easy on phones)</SelectItem>
              <SelectItem value="alnum">Letters and numbers (no look-alikes)</SelectItem>
              <SelectItem value="same_as_username">Same as username (not recommended)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${type}-len`}>Length</Label>
          <Input id={`${type}-len`} type="number" min={4} max={32} value={policy.passwordLength} disabled={policy.passwordMode === "same_as_username"} onChange={(e) => onChange({ passwordLength: Number(e.target.value) })} />
        </div>
      </div>
      <div className="rounded-md bg-surface-sunken p-2 text-xs" aria-live="polite">
        {error ? (
          <p className="text-danger">{errorMessage(error)}</p>
        ) : (
          <>
            <p className="mb-1 text-muted-foreground">Next accounts will look like:</p>
            <ul className="space-y-0.5 font-mono">
              {preview?.samples.map((s) => <li key={s.username}>{s.username} <span className="text-muted-foreground">/ {s.password}</span></li>)}
            </ul>
            {preview?.warning && <p className="mt-1 text-warning">{preview.warning}</p>}
          </>
        )}
      </div>
    </div>
  );
}
