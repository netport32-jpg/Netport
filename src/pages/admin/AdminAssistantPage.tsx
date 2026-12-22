import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bot, KeyRound, Loader2, ShieldCheck, Sparkles, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { WhatsappConnectCard } from "@/components/admin/WhatsappConnectCard";
import { KnowledgeCard } from "@/components/admin/assistant/KnowledgeCard";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import { formatCurrency } from "@/lib/format";
import { assistantApi, creditsToKes, type AssistantSettings, type AssistantSettingsPatch } from "@/lib/s9-api";
import { cn } from "@/lib/utils";
import { aiCreditForKes } from "@/lib/topup-bonus";
import { adminApi } from "@/lib/admin-api";
import { useAuth } from "@/stores/auth";
import { PayNetPort } from "@/components/admin/billing/PayNetPort";
import { useCheckoutReturn } from "@/components/admin/billing/useCheckoutReturn";

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);

/** Assistant set-up, spend and WhatsApp connection (§19.1, §19.2). */
export default function AdminAssistantPage() {
  const { can } = useAdminPermissions();
  const canManage = can("assistant.manage");
  const settings = useQuery({ queryKey: ["assistant-settings"], queryFn: assistantApi.settings });
  const usage = useQuery({ queryKey: ["assistant-usage"], queryFn: () => assistantApi.usage(30) });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">AI assistant & WhatsApp</h1>
          <p className="text-sm text-muted-foreground">An AI assistant that answers your customers on WhatsApp and in the app, learns from your website and documents, and hands over to your team.</p>
        </div>
        <Button variant="outline" asChild><Link to="/admin/inbox">Open inbox</Link></Button>
      </header>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Last 30 days">
        <Stat label="Conversations (30 days)" value={usage.data?.conversations} loading={usage.isLoading} />
        <Stat label="Solved without staff" value={usage.data ? pct(usage.data.resolutionRate) : undefined} loading={usage.isLoading} hint={usage.data ? `${usage.data.resolvedByAssistant} by the assistant, ${usage.data.resolvedByStaff} by staff` : undefined} />
        <Stat label="Handed to your team" value={usage.data?.handedOff} loading={usage.isLoading} />
        <Stat
          label="Cost per solved chat"
          value={usage.data?.costPerResolvedCredits != null ? formatCurrency(creditsToKes(usage.data.costPerResolvedCredits)) : "–"}
          loading={usage.isLoading}
          hint={usage.data ? `${formatCurrency(creditsToKes(usage.data.creditsSpent))} spent · cache ${pct(usage.data.cacheHitRate)}` : undefined}
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-[1fr_minmax(300px,380px)]">
        <div className="space-y-6">
          {settings.isLoading ? (
            <Skeleton className="h-96 w-full rounded-xl" />
          ) : settings.error || !settings.data ? (
            <Alert variant="destructive"><AlertDescription>{errorMessage(settings.error)}</AlertDescription></Alert>
          ) : (
            <SettingsForm initial={settings.data} canManage={canManage} />
          )}
          <KnowledgeCard canManage={canManage} />
        </div>
        <div className="space-y-6">
          <CreditsCard s={settings.data} />
          <WhatsappConnectCard canManage={canManage} />
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, hint, loading }: { label: string; value: string | number | undefined; hint?: string; loading: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <p className="text-xs text-muted-foreground">{label}</p>
      {loading ? <Skeleton className="mt-2 h-7 w-20" /> : <p className="mt-1 text-2xl font-bold num">{value ?? "–"}</p>}
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function CreditsCard({ s }: { s: AssistantSettings | undefined }) {
  const low = s && s.keyMode === "managed" && s.balanceCredits < 10_000;
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Wallet className="h-5 w-5" /></span>
        <div>
          <h2 className="font-semibold">Assistant credit</h2>
          <p className="text-sm text-muted-foreground">{s?.keyMode === "byo" ? `You're using your own ${s.providers.find((p) => p.id === s.byoProvider)?.label ?? "AI"} account; NetPort doesn't charge for model use.` : "Prepaid. Each reply uses a little; it stops and hands over to your team when it runs out."}</p>
        </div>
      </div>
      {s ? (
        <div className="mt-4 grid grid-cols-2 gap-3">
          {s.keyMode === "managed" && (
            <div><p className="text-xs text-muted-foreground">Balance</p><p className={cn("text-xl font-bold num", low && "text-warning")}>{formatCurrency(creditsToKes(s.balanceCredits))}</p></div>
          )}
          <div>
            <p className="text-xs text-muted-foreground">Used this month{s.keyMode === "byo" ? " (estimate)" : ""}</p>
            <p className="text-xl font-bold num">{formatCurrency(creditsToKes(s.keyMode === "byo" ? s.monthByoCredits : s.monthSpentCredits))}</p>
          </div>
        </div>
      ) : (
        <Skeleton className="mt-4 h-12 w-full" />
      )}
      {low && <p className="mt-3 text-sm text-warning">Running low. Top up below so chats keep getting answered.</p>}
      {s?.keyMode === "managed" && <AiTopUp />}
    </section>
  );
}

const AI_QUICK = [500, 1000, 2000, 5000];

/** Pay NetPort for assistant credit; it is added automatically once M-Pesa or the card payment confirms. */
function AiTopUp() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const session = useAuth((st) => st.session);
  const billing = useQuery({ queryKey: ["admin", "saas-billing"], queryFn: adminApi.getSaasBilling, enabled: can("billing.manage") });
  useCheckoutReturn();
  const [amount, setAmount] = useState("1000");
  if (!can("billing.manage")) return <p className="mt-3 text-xs text-muted-foreground">Ask someone who manages billing to top up.</p>;
  if (!billing.data) return null;
  const kes = Math.floor(Number(amount) || 0);
  const valid = kes >= 100;
  const credit = aiCreditForKes(kes);
  return (
    <div className="mt-4 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Top up</h3>
      <div className="mt-2 flex flex-wrap items-end gap-3">
        <div className="w-36">
          <Label htmlFor="ai-amount">Amount (KES)</Label>
          <Input id="ai-amount" className="mt-1" type="number" inputMode="numeric" min={100} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick amounts">
          {AI_QUICK.map((q) => (
            <Button key={q} type="button" size="sm" variant={kes === q ? "default" : "outline"} onClick={() => setAmount(String(q))}>
              {q.toLocaleString("en-KE")}
            </Button>
          ))}
        </div>
      </div>
      <p className="mt-2 text-sm text-muted-foreground" aria-live="polite">
        {valid
          ? <>You get <b className="text-foreground">{formatCurrency(credit.worthKes)}</b> of assistant credit{credit.bonusKes > 0 ? ` (includes ${credit.bonusPct}% extra)` : kes < 2_000 ? ". KES 2,000 or more gets 2% extra, 5,000 gets 5%, 10,000 gets 8%" : ""}.</>
          : "The smallest top-up is KES 100."}
      </p>
      <div className="mt-3">
        <PayNetPort
          key={kes}
          amountKes={kes}
          receiving={billing.data.receiving}
          accountHint="AICREDITS"
          defaultPhone={session?.user.phone?.replace(/^254/, "0") ?? ""}
          disabled={!valid}
          checkout={() => adminApi.checkoutAiCredits(kes)}
          stk={(phone) => adminApi.stkAiCredits({ amountKes: kes, phone })}
          claim={(provider, reference) => adminApi.claimAiCredits({ amountKes: kes, provider, reference })}
          onPaid={() => void qc.invalidateQueries({ queryKey: ["assistant-settings"] })}
        />
      </div>
    </div>
  );
}

function SettingsForm({ initial, canManage }: { initial: AssistantSettings; canManage: boolean }) {
  const qc = useQueryClient();
  const [form, setForm] = useState(initial);
  const [byoKey, setByoKey] = useState("");
  useEffect(() => setForm(initial), [initial]);
  const set = <K extends keyof AssistantSettings>(k: K, v: AssistantSettings[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = useMutation({
    mutationFn: (patch: AssistantSettingsPatch) => assistantApi.update(patch),
    onSuccess: (data) => {
      qc.setQueryData(["assistant-settings"], data);
      setByoKey("");
      toast.success("Assistant settings saved");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const [providerModels, setProviderModels] = useState<string[]>([]);
  const loadModels = useMutation({
    mutationFn: assistantApi.providerModels,
    onSuccess: (r) => (setProviderModels(r.models), toast.success(`${r.models.length} models found on your account`)),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const provider = form.providers.find((p) => p.id === form.byoProvider) ?? form.providers[0];
  const providerChanged = form.byoProvider !== initial.byoProvider;
  const test = useMutation({
    mutationFn: assistantApi.testKey,
    onSuccess: (r) => (r.ok ? toast.success(`Key works (${r.model ?? "ok"})`) : toast.error(r.error ?? "The key didn't work")),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const submit = () => {
    const patch: AssistantSettingsPatch = {
      enabled: form.enabled,
      answerWhatsapp: form.answerWhatsapp,
      answerApp: form.answerApp,
      tier: form.tier,
      keyMode: form.keyMode,
      persona: form.persona,
      instructions: form.instructions,
      monthlyCapCredits: form.monthlyCapCredits,
      conversationCapCredits: form.conversationCapCredits,
      retentionDays: form.retentionDays,
      ...(form.keyMode === "byo"
        ? {
            byoProvider: form.byoProvider,
            byoModel: form.byoProvider === "anthropic" ? (form.byoModel && form.models.some((m) => m.id === form.byoModel) ? form.byoModel : form.models[0]?.id ?? null) : form.byoModel?.trim() || null,
          }
        : {}),
      ...(byoKey.trim() ? { byoKey: byoKey.trim() } : {}),
    };
    save.mutate(patch);
  };

  const disabled = !canManage || save.isPending;
  const kesField = (credits: number | null) => (credits === null ? "" : String(creditsToKes(credits)));
  const toCredits = (kes: string) => (kes.trim() === "" ? null : Math.round(Number(kes) * 100));

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <section className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Bot className="h-5 w-5" /></span>
            <div>
              <h2 className="font-semibold">Assistant</h2>
              <p className="text-sm text-muted-foreground">Only helps with your internet service. It can't give refunds, credits or plan changes; those go to your team.</p>
            </div>
          </div>
          <Switch checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} disabled={disabled} aria-label="Assistant on" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex items-center justify-between gap-3 rounded-lg border border-border p-3 text-sm">
            Answer WhatsApp
            <Switch checked={form.answerWhatsapp} onCheckedChange={(v) => set("answerWhatsapp", v)} disabled={disabled || !form.enabled} />
          </label>
          <label className="flex items-center justify-between gap-3 rounded-lg border border-border p-3 text-sm">
            Answer in-app chat
            <Switch checked={form.answerApp} onCheckedChange={(v) => set("answerApp", v)} disabled={disabled || !form.enabled} />
          </label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="persona">Name it uses</Label>
            <Input id="persona" value={form.persona} maxLength={60} placeholder="e.g. Amani" onChange={(e) => set("persona", e.target.value)} disabled={disabled} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="retention">Keep chats for (days)</Label>
            <Input id="retention" type="number" min={7} max={730} value={form.retentionDays} onChange={(e) => set("retentionDays", Number(e.target.value))} disabled={disabled} />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="instructions">House rules (how it should behave)</Label>
          <Textarea
            id="instructions"
            rows={4}
            maxLength={2000}
            value={form.instructions}
            placeholder={"Always greet in Swahili first.\nNever promise a technician on Sundays.\nFacts like prices and areas go in “What your assistant knows” below."}
            onChange={(e) => set("instructions", e.target.value)}
            disabled={disabled}
          />
          <p className="text-xs text-muted-foreground">{form.instructions.length}/2000. Its safety rules always come first.</p>
        </div>
      </section>

      <section className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Sparkles className="h-5 w-5" /></span>
          <div>
            <h2 className="font-semibold">Quality and spending</h2>
            <p className="text-sm text-muted-foreground">Standard is fast and cheap; Advanced handles harder cases better.</p>
          </div>
        </div>
        <RadioGroup value={form.keyMode === "byo" ? "byo" : form.tier} onValueChange={(v) => (v === "byo" ? set("keyMode", "byo") : setForm((f) => ({ ...f, keyMode: "managed", tier: v as "standard" | "advanced" })))} className="grid gap-3 sm:grid-cols-3" disabled={disabled}>
          {[
            { id: "standard", title: "Standard", body: "Most chats. Lowest cost." },
            { id: "advanced", title: "Advanced", body: "Best answers; costs more per chat." },
            { id: "byo", title: "Your own AI account", body: "Claude, ChatGPT, Gemini, Grok and more. Billed to you by them." },
          ].map((o) => (
            <Label key={o.id} htmlFor={`tier-${o.id}`} className="flex cursor-pointer gap-3 rounded-lg border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
              <RadioGroupItem id={`tier-${o.id}`} value={o.id} className="mt-0.5" />
              <span><span className="block font-medium">{o.title}</span><span className="block text-xs font-normal text-muted-foreground">{o.body}</span></span>
            </Label>
          ))}
        </RadioGroup>

        {form.keyMode === "byo" && (
          <div className="space-y-3 rounded-lg border border-border p-3">
            <div className="space-y-1.5">
              <Label htmlFor="byo-provider">AI company</Label>
              <select
                id="byo-provider"
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={form.byoProvider}
                onChange={(e) => {
                  const next = form.providers.find((p) => p.id === e.target.value)!;
                  setProviderModels([]);
                  setForm((f) => ({ ...f, byoProvider: next.id, byoModel: next.id === "anthropic" ? f.models[0]?.id ?? null : next.suggestedModel }));
                }}
                disabled={disabled}
              >
                {form.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="byo-key" className="flex items-center gap-1.5"><KeyRound className="h-4 w-4" />{provider.label} API key</Label>
              <Input
                id="byo-key"
                type="password"
                autoComplete="off"
                value={byoKey}
                placeholder={form.byoKeySet && !providerChanged ? "Saved (paste a new key to replace it)" : provider.keyHint}
                onChange={(e) => setByoKey(e.target.value)}
                disabled={disabled}
              />
              <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5" />Stored encrypted; never shown again.
                <a className="underline" href={provider.keysUrl} target="_blank" rel="noreferrer noopener">Get a key from {provider.label.split(" (")[0]}</a>
              </p>
              {providerChanged && initial.byoKeySet && <p className="text-xs text-warning">Changing company removes the saved key. Paste a key for {provider.label}.</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="byo-model">Model</Label>
              {form.byoProvider === "anthropic" ? (
                <select id="byo-model" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={form.byoModel ?? form.models[0]?.id} onChange={(e) => set("byoModel", e.target.value)} disabled={disabled}>
                  {form.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              ) : (
                <>
                  <div className="flex gap-2">
                    <Input id="byo-model" list="byo-model-list" value={form.byoModel ?? ""} placeholder={provider.suggestedModel} onChange={(e) => set("byoModel", e.target.value)} disabled={disabled} />
                    <datalist id="byo-model-list">{providerModels.map((m) => <option key={m} value={m} />)}</datalist>
                    {form.byoKeySet && !providerChanged && (
                      <Button type="button" variant="outline" onClick={() => loadModels.mutate()} disabled={loadModels.isPending}>
                        {loadModels.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Load my models
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Pick a model that supports tools (function calling). NetPort tests its assistant on Claude; with other models, try a few chats with “Test key” and the in-app chat before turning it on for customers.
                  </p>
                </>
              )}
            </div>
            {form.byoKeySet && !providerChanged && (
              <Button type="button" variant="outline" size="sm" onClick={() => test.mutate()} disabled={test.isPending || !canManage}>
                {test.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Test key
              </Button>
            )}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="cap-month">Monthly limit (KES)</Label>
            <Input id="cap-month" type="number" min={1} step="1" placeholder="No limit" value={kesField(form.monthlyCapCredits)} onChange={(e) => set("monthlyCapCredits", toCredits(e.target.value))} disabled={disabled} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cap-conv">Limit per conversation (KES)</Label>
            <Input id="cap-conv" type="number" min={0.5} step="0.5" value={kesField(form.conversationCapCredits)} onChange={(e) => set("conversationCapCredits", toCredits(e.target.value) ?? 2000)} disabled={disabled} />
          </div>
        </div>
      </section>

      {form.enabled && form.answerWhatsapp && (
        <Alert>
          <AlertTitle>Before you switch on WhatsApp answers</AlertTitle>
          <AlertDescription>Connect your number on the right. Customers are recognised by their WhatsApp number or verified with an SMS code before the assistant reads any account details.</AlertDescription>
        </Alert>
      )}

      {canManage && (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => (setForm(initial), setByoKey(""))} disabled={save.isPending}>Reset</Button>
          <Button type="submit" disabled={save.isPending}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
        </div>
      )}
    </form>
  );
}
