import { GuideLink } from "@/components/admin/settings/SectionHeader";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CreditCard, ExternalLink, Eye, EyeOff, Loader2, Pencil, Plus, Trash2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";

// ---------------------------------------------------------------- types

interface GatewayField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
  type?: "text" | "number";
}
interface GatewayInfo {
  id: string;
  name: string;
  pays: string;
  blurb: string;
  keysUrl: string;
  defaultLabel: string;
  fields: GatewayField[];
  webhookHelp: string | null;
}
interface GatewayView {
  provider: string;
  configured: boolean;
  enabled: boolean;
  label: string | null;
  config: Record<string, string | number | null>;
  secretsHint: string | null;
  webhookUrl: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** Paystack only: M-Pesa prompts sent with the same key. */
  prompt?: { configured: boolean; enabled: boolean };
}
interface ShownMethod {
  name: string;
  detail: string | null;
  state: "shown" | "some" | "hidden";
  reason: string | null;
}
interface OfflineKind {
  id: string;
  name: string;
  group: string;
  numberLabel: string;
  numberPlaceholder?: string;
  nameLabel?: string;
  referenceDefault?: string;
}
interface OfflineMethod {
  id: string;
  kind: string;
  label: string;
  number: string;
  accountName: string | null;
  reference: string | null;
  instructions: string | null;
  enabled: boolean;
}

const gatewaysApi = {
  list: () => api.get<{ catalog: GatewayInfo[]; gateways: GatewayView[] }>("/tenant/payment-gateways"),
  save: (provider: string, b: { enabled?: boolean; label?: string | null; secrets?: Record<string, string>; config?: Record<string, string | number | null> }) =>
    api.put<GatewayView>(`/tenant/payment-gateways/${provider}`, b),
  toggle: (provider: string, enabled: boolean) => api.patch<GatewayView>(`/tenant/payment-gateways/${provider}`, { enabled }),
  paystackPrompt: (enabled: boolean) => api.patch<GatewayView>("/tenant/payment-gateways/paystack/prompt", { enabled }),
  shown: () => api.get<{ methods: ShownMethod[] }>("/tenant/pay-methods/shown"),
  remove: (provider: string) => api.del(`/tenant/payment-gateways/${provider}`),
  test: (provider: string) => api.post<{ ok: boolean; error: string | null; ms: number }>(`/tenant/payment-gateways/${provider}/test`),
  offline: () => api.get<{ catalog: OfflineKind[]; methods: OfflineMethod[] }>("/tenant/pay-methods"),
  saveOffline: (id: string | null, b: Omit<OfflineMethod, "id">) => (id ? api.put<OfflineMethod>(`/tenant/pay-methods/${id}`, b) : api.post<OfflineMethod>("/tenant/pay-methods", b)),
  removeOffline: (id: string) => api.del(`/tenant/pay-methods/${id}`),
};

/** Every saved change here can change what customers see. */
const SHOWN_KEY = ["admin", "shown-pay-methods"];

/** Settings → Payments: what customers see right now, and why anything is missing. */
export function WhatCustomersSee() {
  const q = useQuery({ queryKey: SHOWN_KEY, queryFn: gatewaysApi.shown, staleTime: 0 });
  const methods = q.data?.methods ?? [];
  const seen = methods.filter((m) => m.state !== "hidden");
  const hidden = methods.filter((m) => m.state === "hidden");
  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Eye className="h-5 w-5" aria-hidden /> What customers see</h2>
      <GuideLink guide="shownMethods" about="What customers see" className="mb-1" />
      <p className="mb-4 text-sm text-muted-foreground">
        The same list shows in your app, on the page for new requests and when someone pays to reconnect. Hotspot pages use the M-Pesa prompt only.
      </p>
      {q.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : q.error ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <p>{errorMessage(q.error, "Couldn't load the list.")}</p>
          <Button size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button>
        </div>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-semibold">Showing</h3>
            {!seen.length ? (
              <p className="rounded-lg bg-warning-soft p-3 text-sm text-warning">Nothing. Customers are asked to call you to pay. Switch on at least one way to pay below.</p>
            ) : (
              <ul className="space-y-2">{seen.map((m, i) => <ShownLine key={i} m={m} />)}</ul>
            )}
          </div>
          {hidden.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold">Not showing</h3>
              <ul className="space-y-2">{hidden.map((m, i) => <ShownLine key={i} m={m} />)}</ul>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

function ShownLine({ m }: { m: ShownMethod }) {
  const Icon = m.state === "hidden" ? EyeOff : CheckCircle2;
  return (
    <li className="flex gap-2 text-sm">
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${m.state === "hidden" ? "text-muted-foreground" : "text-success"}`} aria-hidden />
      <div className="min-w-0">
        <p className="break-words font-medium">{m.name}{m.detail && <span className="font-normal text-muted-foreground"> · {m.detail}</span>}</p>
        {m.reason && <p className="break-words text-muted-foreground">{m.reason}</p>}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- online

/** Settings → Payments: card, PayPal and other hosted-checkout providers, each with its own keys. */
export function OnlineGatewaysSection() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["payment-gateways"], queryFn: gatewaysApi.list });
  const [editing, setEditing] = useState<GatewayInfo | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "collection-accounts"] });
    void qc.invalidateQueries({ queryKey: SHOWN_KEY });
    return qc.invalidateQueries({ queryKey: ["payment-gateways"] });
  };
  const prompt = useMutation({
    mutationFn: gatewaysApi.paystackPrompt,
    onSuccess: () => void refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: (a: { provider: string; enabled: boolean }) => gatewaysApi.toggle(a.provider, a.enabled),
    onSuccess: () => void refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  /** The key is saved for prompts already: the page opens with the same one. */
  const share = useMutation({
    mutationFn: () => gatewaysApi.save("paystack", { enabled: true }),
    onSuccess: () => void refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: gatewaysApi.test,
    onSuccess: (r) => (r.ok ? toast.success(`Connected (${r.ms} ms)`) : toast.error(r.error ?? "Not connected"), void refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: gatewaysApi.remove,
    onSuccess: () => (toast.success("Disconnected"), void refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const byId = new Map(q.data?.gateways.map((g) => [g.provider, g]));

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><CreditCard className="h-5 w-5" /> Online payments</h2>
      <GuideLink guide="online" about="Online payments" className="mb-1" />
      <p className="mb-4 text-sm text-muted-foreground">
        Let customers pay by card, PayPal and more. Connect your own account with each provider: the money goes straight to you, and NetPort credits the customer as soon as the provider confirms the payment.
      </p>
      {q.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {q.data?.catalog.map((g) => {
            const v = byId.get(g.id);
            return (
              <div key={g.id} className="flex flex-col rounded-lg border border-border p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">{g.name}</p>
                    <p className="text-xs text-muted-foreground">{g.pays}</p>
                  </div>
                  {v?.configured && !v.prompt && (
                    <label className="flex items-center gap-2 text-xs">
                      <Switch checked={v.enabled} onCheckedChange={(on) => toggle.mutate({ provider: g.id, enabled: on })} aria-label={`Offer ${g.name} to customers`} />
                      {v.enabled ? "On" : "Off"}
                    </label>
                  )}
                </div>
                <p className="mt-2 flex-1 text-xs text-muted-foreground">{g.blurb}</p>
                {v?.prompt && (v.configured || v.prompt.configured) && (
                  <div className="mt-3 divide-y divide-border rounded-md border border-border text-sm">
                    <label className="flex min-h-11 items-center justify-between gap-3 px-3 py-2">
                      <span>M-Pesa prompt on the phone</span>
                      <Switch checked={v.prompt.enabled} disabled={prompt.isPending} onCheckedChange={(on) => prompt.mutate(on)} aria-label="M-Pesa prompt on the phone" />
                    </label>
                    <label className="flex min-h-11 items-center justify-between gap-3 px-3 py-2">
                      <span>Card and mobile money page</span>
                      <Switch
                        checked={v.enabled}
                        disabled={toggle.isPending || share.isPending}
                        onCheckedChange={(on) => (v.configured ? toggle.mutate({ provider: g.id, enabled: on }) : share.mutate())}
                        aria-label="Card and mobile money page"
                      />
                    </label>
                  </div>
                )}
                {v?.configured && (
                  <p className={`mt-2 text-xs ${v.lastError ? "text-danger" : "text-success"}`}>
                    {v.lastError ? v.lastError : <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3" /> Connected{v.secretsHint ? ` · key …${v.secretsHint}` : ""}</span>}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant={v?.configured ? "outline" : "default"} onClick={() => setEditing(g)}>{v?.configured ? "Edit" : "Connect"}</Button>
                  {v?.configured && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => test.mutate(g.id)} disabled={test.isPending}>Test</Button>
                      <Button size="sm" variant="ghost" className="text-danger" onClick={() => confirm(v.prompt?.enabled ? `Disconnect the ${g.name} payment page? M-Pesa prompts stay on until you switch them off.` : `Disconnect ${g.name}? Customers will no longer see it.`) && remove.mutate(g.id)}>Disconnect</Button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {editing && <GatewayDialog info={editing} view={byId.get(editing.id)} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), void refresh())} />}
    </article>
  );
}

function GatewayDialog({ info, view, onClose, onSaved }: { info: GatewayInfo; view?: GatewayView; onClose: () => void; onSaved: () => void }) {
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [config, setConfig] = useState<Record<string, string>>(() =>
    Object.fromEntries(info.fields.filter((f) => !f.secret).map((f) => [f.key, view?.config[f.key] != null ? String(view.config[f.key]) : (f.options?.[0]?.value ?? "")])),
  );
  const [label, setLabel] = useState(view?.label ?? "");
  const keySaved = view?.configured || view?.prompt?.configured;
  const save = useMutation({
    mutationFn: () =>
      gatewaysApi.save(info.id, {
        label: label.trim() || null,
        secrets: Object.fromEntries(Object.entries(secrets).filter(([, v]) => v.trim())),
        config: Object.fromEntries(info.fields.filter((f) => !f.secret).map((f) => [f.key, f.type === "number" ? (config[f.key] ? Number(config[f.key]) : null) : config[f.key] || null])),
      }),
    onSuccess: () => (toast.success(`${info.name} connected`), onSaved()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{view?.configured ? `Edit ${info.name}` : `Connect ${info.name}`}</DialogTitle>
          <DialogDescription>
            {info.blurb}{" "}
            <a href={info.keysUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline">Where to find the keys <ExternalLink className="h-3 w-3" /></a>
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          {info.fields.map((f) => (
            <div key={f.key} className="space-y-1.5">
              <Label htmlFor={`gw-${f.key}`}>{f.label}</Label>
              {f.options ? (
                <Select value={config[f.key]} onValueChange={(v) => setConfig((c) => ({ ...c, [f.key]: v }))}>
                  <SelectTrigger id={`gw-${f.key}`}><SelectValue /></SelectTrigger>
                  <SelectContent>{f.options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                </Select>
              ) : f.secret ? (
                <Input
                  id={`gw-${f.key}`}
                  type="password"
                  autoComplete="off"
                  value={secrets[f.key] ?? ""}
                  placeholder={keySaved ? "Saved. Leave blank to keep it" : f.placeholder}
                  required={f.required && !keySaved}
                  onChange={(e) => setSecrets((s) => ({ ...s, [f.key]: e.target.value }))}
                />
              ) : (
                <Input
                  id={`gw-${f.key}`}
                  type={f.type === "number" ? "number" : "text"}
                  step={f.type === "number" ? "0.01" : undefined}
                  value={config[f.key] ?? ""}
                  placeholder={f.placeholder}
                  required={f.required}
                  onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))}
                />
              )}
              {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
            </div>
          ))}
          <div className="space-y-1.5">
            <Label htmlFor="gw-label">Name customers see (optional)</Label>
            <Input id="gw-label" value={label} maxLength={60} placeholder={info.defaultLabel} onChange={(e) => setLabel(e.target.value)} />
          </div>
          {view?.webhookUrl && info.webhookHelp && (
            <div className="rounded-md bg-muted p-3 text-xs">
              <p className="mb-1 font-medium">Optional, for instant confirmation: paste this in {info.webhookHelp}</p>
              <code className="block break-all">{view.webhookUrl}</code>
              <p className="mt-1 text-muted-foreground">Without it, payments are still checked automatically within a few minutes.</p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Check and save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- offline

/** Settings → Payments: details customers use to pay outside the app (Airtel Money, Wise, cash…). */
export function OtherWaysToPaySection() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["pay-methods"], queryFn: gatewaysApi.offline });
  const [editing, setEditing] = useState<OfflineMethod | "new" | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: SHOWN_KEY });
    return qc.invalidateQueries({ queryKey: ["pay-methods"] });
  };
  const toggle = useMutation({
    mutationFn: (m: OfflineMethod) => gatewaysApi.saveOffline(m.id, { ...m, enabled: !m.enabled }),
    onSuccess: () => void refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: gatewaysApi.removeOffline,
    onSuccess: () => (toast.success("Removed"), void refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const kinds = q.data?.catalog ?? [];
  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Wallet className="h-5 w-5" /> Other ways to pay</h2>
        <Button size="sm" onClick={() => setEditing("new")}><Plus className="mr-1 h-4 w-4" /> Add a way to pay</Button>
      </div>
      <GuideLink guide="offline" about="Other ways to pay" className="mb-1" />
      <p className="mb-4 text-sm text-muted-foreground">
        Airtel Money, T-Kash, bank paybills, PesaLink, Wise, Sendwave, WorldRemit, Western Union, USDT, cash at your office and more. Customers see these details, pay, then send you their transaction code to approve.
      </p>
      {q.isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : !q.data?.methods.length ? (
        <p className="text-sm text-muted-foreground">None yet.</p>
      ) : (
        <ul className="divide-y divide-border">
          {q.data.methods.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="font-medium">{m.label}</p>
                <p className="truncate text-xs text-muted-foreground">{m.number}{m.accountName ? ` · ${m.accountName}` : ""}{m.reference ? ` · Ref: ${m.reference}` : ""}</p>
              </div>
              <div className="flex items-center gap-1">
                <Switch checked={m.enabled} onCheckedChange={() => toggle.mutate(m)} aria-label={`Show ${m.label} to customers`} />
                <Button size="icon" variant="ghost" aria-label="Edit" onClick={() => setEditing(m)}><Pencil className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" className="text-danger" aria-label="Remove" onClick={() => confirm(`Remove ${m.label}?`) && remove.mutate(m.id)}><Trash2 className="h-4 w-4" /></Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && <OfflineDialog kinds={kinds} method={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), void refresh())} />}
    </article>
  );
}

function OfflineDialog({ kinds, method, onClose, onSaved }: { kinds: OfflineKind[]; method: OfflineMethod | null; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState(method?.kind ?? "airtel_money");
  const k = kinds.find((x) => x.id === kind);
  const [label, setLabel] = useState(method?.label ?? "");
  const [number, setNumber] = useState(method?.number ?? "");
  const [accountName, setAccountName] = useState(method?.accountName ?? "");
  const [reference, setReference] = useState(method?.reference ?? k?.referenceDefault ?? "");
  const [instructions, setInstructions] = useState(method?.instructions ?? "");
  const groups = useMemo(() => [...new Set(kinds.map((x) => x.group))], [kinds]);
  const save = useMutation({
    mutationFn: () =>
      gatewaysApi.saveOffline(method?.id ?? null, {
        kind,
        label: label.trim() || k?.name || kind,
        number: number.trim(),
        accountName: accountName.trim() || null,
        reference: reference.trim() || null,
        instructions: instructions.trim() || null,
        enabled: method?.enabled ?? true,
      }),
    onSuccess: () => (toast.success("Saved"), onSaved()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{method ? "Edit way to pay" : "Add a way to pay"}</DialogTitle></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => (e.preventDefault(), number.trim().length >= 2 && save.mutate())}>
          <div className="space-y-1.5">
            <Label>Method</Label>
            <Select value={kind} onValueChange={(v) => { setKind(v); const nk = kinds.find((x) => x.id === v); if (!reference && nk?.referenceDefault) setReference(nk.referenceDefault); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {groups.map((g) => (
                  <SelectGroup key={g}>
                    <SelectLabel>{g}</SelectLabel>
                    {kinds.filter((x) => x.group === g).map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5"><Label htmlFor="om-num">{k?.numberLabel ?? "Details"}</Label><Input id="om-num" value={number} maxLength={200} placeholder={k?.numberPlaceholder} onChange={(e) => setNumber(e.target.value)} required /></div>
          {k?.nameLabel && <div className="space-y-1.5"><Label htmlFor="om-name">{k.nameLabel}</Label><Input id="om-name" value={accountName} maxLength={120} onChange={(e) => setAccountName(e.target.value)} /></div>}
          <div className="space-y-1.5">
            <Label htmlFor="om-ref">Reference to quote (optional)</Label>
            <Input id="om-ref" value={reference} maxLength={80} placeholder="{account}" onChange={(e) => setReference(e.target.value)} />
            <p className="text-xs text-muted-foreground">Write {"{account}"} and each customer sees their own account number.</p>
          </div>
          <div className="space-y-1.5"><Label htmlFor="om-ins">Instructions (optional)</Label><Textarea id="om-ins" rows={3} value={instructions} maxLength={600} onChange={(e) => setInstructions(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="om-label">Name customers see (optional)</Label><Input id="om-label" value={label} maxLength={60} placeholder={k?.name} onChange={(e) => setLabel(e.target.value)} /></div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || number.trim().length < 2}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
