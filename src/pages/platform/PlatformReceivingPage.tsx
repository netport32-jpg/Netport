import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Landmark, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { platformApi, type PlatformReceivingUpdate } from "@/lib/platform-api";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";

export default function PlatformReceivingPage() {
  const qc = useQueryClient();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["plat", "receiving"],
    queryFn: platformApi.getReceiving,
  });

  const [form, setForm] = useState<PlatformReceivingUpdate>({});
  const [secrets, setSecrets] = useState({ consumerKey: "", consumerSecret: "", passkey: "", paystack: "" });

  useEffect(() => {
    if (!data) return;
    setForm({
      mpesaEnabled: data.mpesaEnabled,
      mpesaInstrument: data.mpesaInstrument,
      mpesaShortcode: data.mpesaShortcode,
      mpesaTillNumber: data.mpesaTillNumber,
      mpesaAccountLabel: data.mpesaAccountLabel,
      collectionMode: data.collectionMode,
      credentialMode: data.credentialMode,
      environment: data.environment,
      bankEnabled: data.bankEnabled,
      bankName: data.bankName,
      bankAccountName: data.bankAccountName,
      bankAccountNumber: data.bankAccountNumber,
      bankBranch: data.bankBranch,
      instructionsNote: data.instructionsNote,
      defaultSmsKesPerSegment: data.defaultSmsKesPerSegment,
      suspendAfterDays: data.suspendAfterDays,
      suspensionGraceDays: data.suspensionGraceDays as 7 | 14 | 30,
      paystackEnabled: data.paystack.enabled,
    });
  }, [data]);

  const save = useMutation({
    mutationFn: () =>
      platformApi.updateReceiving({
        ...form,
        consumerKey: secrets.consumerKey || undefined,
        consumerSecret: secrets.consumerSecret || undefined,
        passkey: secrets.passkey || undefined,
        paystackSecretKey: secrets.paystack.trim() || undefined,
      }),
    onSuccess: () => {
      toast({ title: "Receiving methods saved" });
      setSecrets({ consumerKey: "", consumerSecret: "", passkey: "", paystack: "" });
      qc.invalidateQueries({ queryKey: ["plat", "receiving"] });
    },
    onError: (e) => toast({ title: "Save failed", description: errorMessage(e), variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (isError || !data) {
    return <p className="text-sm text-destructive">{errorMessage(error)}</p>;
  }

  const set = <K extends keyof PlatformReceivingUpdate>(key: K, value: PlatformReceivingUpdate[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Receiving methods</h1>
        <p className="text-sm text-muted-foreground">
          Where ISPs pay NetPort SaaS fees and message top-ups. Never the subscriber Paybill — configure your Till/bank only.
        </p>
      </header>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-primary" />
          <h2 className="font-semibold">Pay online with Paystack (recommended)</h2>
          <div className="ml-auto flex items-center gap-2">
            <Label htmlFor="paystack-on">On</Label>
            <Switch id="paystack-on" checked={!!form.paystackEnabled} onCheckedChange={(v) => set("paystackEnabled", v)} />
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          ISPs press <b>Pay</b> and finish on Paystack's page with a card, M-Pesa or bank. Payments are confirmed automatically, so
          nobody pastes codes and nobody has to approve them.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={data.paystack.configured ? `Secret key (saved, ends ${data.paystack.last4 ?? "…"})` : "Secret key"}>
            <Input
              type="password"
              autoComplete="off"
              placeholder="sk_live_…"
              value={secrets.paystack}
              onChange={(e) => setSecrets((s) => ({ ...s, paystack: e.target.value }))}
            />
          </Field>
          <Field label="Webhook URL (paste in Paystack → Settings → API keys & webhooks)">
            <Input readOnly value={data.paystack.webhookUrl} onFocus={(e) => e.currentTarget.select()} />
          </Field>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-primary" />
          <h2 className="font-semibold">M-Pesa</h2>
          <div className="ml-auto flex items-center gap-2">
            <Label htmlFor="mpesa-on">Enabled</Label>
            <Switch id="mpesa-on" checked={!!form.mpesaEnabled} onCheckedChange={(v) => set("mpesaEnabled", v)} />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Instrument">
            <Select value={form.mpesaInstrument} onValueChange={(v) => set("mpesaInstrument", v as "paybill" | "till")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="till">Till (Buy Goods)</SelectItem>
                <SelectItem value="paybill">Paybill</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Shortcode / store number">
            <Input value={form.mpesaShortcode ?? ""} onChange={(e) => set("mpesaShortcode", e.target.value || null)} />
          </Field>
          <Field label="Till number (if different)">
            <Input value={form.mpesaTillNumber ?? ""} onChange={(e) => set("mpesaTillNumber", e.target.value || null)} />
          </Field>
          <Field label="Paybill account label">
            <Input value={form.mpesaAccountLabel ?? ""} onChange={(e) => set("mpesaAccountLabel", e.target.value || null)} placeholder="NETPORT" />
          </Field>
          <Field label="Collection mode">
            <Select value={form.collectionMode} onValueChange={(v) => set("collectionMode", v as "instructions_only" | "stk_live")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="instructions_only">Instructions + claim</SelectItem>
                <SelectItem value="stk_live">STK live</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Environment">
            <Select value={form.environment} onValueChange={(v) => set("environment", v as "sandbox" | "production")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="sandbox">Sandbox</SelectItem>
                <SelectItem value="production">Production</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>

        <div className="rounded-lg border border-border/60 bg-surface-sunken p-3 space-y-3">
          <p className="text-sm font-medium">Daraja credentials (encrypted)</p>
          <p className="text-xs text-muted-foreground">
            Credential mode: {data.credentialMode}. Passkey {data.credentials.passkey.configured ? `••••${data.credentials.passkey.last4}` : "not set"}.
            {data.credentials.usingEnvPlatformApp && " Using MPESA_PLATFORM_* env for consumer key/secret."}
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Consumer key">
              <Input type="password" autoComplete="off" value={secrets.consumerKey} onChange={(e) => setSecrets((s) => ({ ...s, consumerKey: e.target.value }))} placeholder={data.credentials.consumerKey.configured ? "Leave blank to keep" : ""} />
            </Field>
            <Field label="Consumer secret">
              <Input type="password" autoComplete="off" value={secrets.consumerSecret} onChange={(e) => setSecrets((s) => ({ ...s, consumerSecret: e.target.value }))} />
            </Field>
            <Field label="Lipa na M-Pesa passkey">
              <Input type="password" autoComplete="off" value={secrets.passkey} onChange={(e) => setSecrets((s) => ({ ...s, passkey: e.target.value }))} />
            </Field>
          </div>
          <Field label="Credential mode">
            <Select value={form.credentialMode} onValueChange={(v) => set("credentialMode", v as "platform_app" | "own_app")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="platform_app">Platform env app (MPESA_PLATFORM_*)</SelectItem>
                <SelectItem value="own_app">Own Daraja app (keys above)</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <p className="text-xs text-muted-foreground break-all">STK callback: {data.webhookCallbackUrl}</p>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-2">
          <Landmark className="h-4 w-4 text-primary" />
          <h2 className="font-semibold">Bank (instructions only)</h2>
          <div className="ml-auto flex items-center gap-2">
            <Label htmlFor="bank-on">Enabled</Label>
            <Switch id="bank-on" checked={!!form.bankEnabled} onCheckedChange={(v) => set("bankEnabled", v)} />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Bank name">
            <Input value={form.bankName ?? ""} onChange={(e) => set("bankName", e.target.value || null)} />
          </Field>
          <Field label="Account name">
            <Input value={form.bankAccountName ?? ""} onChange={(e) => set("bankAccountName", e.target.value || null)} />
          </Field>
          <Field label="Account number">
            <Input value={form.bankAccountNumber ?? ""} onChange={(e) => set("bankAccountNumber", e.target.value || null)} />
          </Field>
          <Field label="Branch">
            <Input value={form.bankBranch ?? ""} onChange={(e) => set("bankBranch", e.target.value || null)} />
          </Field>
        </div>
        <Field label="Note shown to ISPs">
          <Input value={form.instructionsNote ?? ""} onChange={(e) => set("instructionsNote", e.target.value || null)} />
        </Field>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs space-y-4">
        <h2 className="font-semibold">Pricing &amp; suspension lifecycle</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Default KES / SMS segment">
            <Input
              type="number"
              min={0}
              value={form.defaultSmsKesPerSegment ?? 1}
              onChange={(e) => set("defaultSmsKesPerSegment", Number(e.target.value))}
            />
          </Field>
          <Field label="Days after the due date before pausing">
            <Input
              type="number"
              min={0}
              value={form.suspendAfterDays ?? 3}
              onChange={(e) => set("suspendAfterDays", Number(e.target.value))}
            />
          </Field>
          <Field label="Days paused before data is deleted">
            <Select
              value={String(form.suspensionGraceDays ?? 30)}
              onValueChange={(v) => set("suspensionGraceDays", Number(v) as 7 | 14 | 30)}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="7">7 days</SelectItem>
                <SelectItem value="14">14 days</SelectItem>
                <SelectItem value="30">30 days (default)</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">
          Bills are due after 7 days. The ISP is emailed 2 days before, on the day, when late, when paused, and a week and a day before its data is deleted. Paying brings everything back.
        </p>
      </section>

      <Button onClick={() => save.mutate()} disabled={save.isPending}>
        {save.isPending ? "Saving…" : "Save receiving settings"}
      </Button>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}
