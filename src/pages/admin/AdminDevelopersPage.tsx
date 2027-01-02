import { GuideLink } from "@/components/admin/settings/SectionHeader";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Loader2, Plus, RotateCw, Send, Trash2, Webhook } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";

const formatDateTime = (iso: string) => formatDate(iso, { dateStyle: "medium", timeStyle: "short" });
import { PUBLIC_API_BASE, developerApi, type WebhookEndpoint } from "@/lib/developer-api";

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => void navigator.clipboard.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)))}
    >
      {done ? <Check className="mr-1 h-3 w-3" /> : <Copy className="mr-1 h-3 w-3" />}
      {done ? "Copied" : label}
    </Button>
  );
}

/** A secret shown once, with a clear warning. */
function ShowOnce({ title, value, onClose }: { title: string; value: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Copy it now and keep it somewhere safe. For your security it won't be shown again.</DialogDescription>
        </DialogHeader>
        <code className="block break-all rounded-md bg-muted p-3 font-mono text-sm">{value}</code>
        <DialogFooter>
          <CopyButton text={value} />
          <Button onClick={onClose}>I've saved it</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Settings → Developers: API keys, webhooks and a short API reference. */
export default function AdminDevelopersPage() {
  const catalog = useQuery({ queryKey: ["developers", "catalog"], queryFn: developerApi.catalog, staleTime: Infinity });
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Developers</h1>
        <p className="text-sm text-muted-foreground">
          Connect your own systems: accounting, a CRM, your website or a reporting tool. API keys let them read and update your data; webhooks tell them the moment something happens.
        </p>
      </header>
      <KeysSection scopes={catalog.data?.scopes ?? []} />
      <WebhooksSection events={catalog.data?.events ?? []} />
      <Reference />
    </div>
  );
}

function KeysSection({ scopes }: { scopes: { id: string; label: string }[] }) {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ["developers", "keys"], queryFn: developerApi.keys });
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: developerApi.revokeKey,
    onSuccess: () => (toast.success("Key revoked. Anything using it stops working within 30 seconds."), qc.invalidateQueries({ queryKey: ["developers", "keys"] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><KeyRound className="h-5 w-5" /> API keys</h2>
        <Button onClick={() => setCreating(true)}><Plus className="mr-1 h-4 w-4" /> New key</Button>
      </div>
      {keys.isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : !keys.data?.length ? (
        <p className="text-sm text-muted-foreground">No keys yet. Create one for each system that connects, so you can revoke one without breaking the others.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr><th className="py-2 text-left font-medium">Name</th><th className="text-left font-medium">Key</th><th className="text-left font-medium">Can</th><th className="text-left font-medium">Last used</th><th /></tr>
            </thead>
            <tbody>
              {keys.data.map((k) => (
                <tr key={k.id} className={`border-t border-border ${k.revokedAt ? "opacity-50" : ""}`}>
                  <td className="py-2">{k.name}{k.revokedAt && <span className="ml-2 text-xs">(revoked)</span>}</td>
                  <td className="font-mono text-xs">{k.prefix}…</td>
                  <td className="text-xs">{k.scopes.join(", ")}</td>
                  <td className="text-xs">{k.lastUsedAt ? formatDateTime(k.lastUsedAt) : "Never"}{k.expiresAt && <div>Expires {formatDate(k.expiresAt)}</div>}</td>
                  <td className="text-right">
                    {!k.revokedAt && (
                      <Button size="sm" variant="ghost" className="text-danger" onClick={() => confirm(`Revoke "${k.name}"? Systems using it will stop working.`) && revoke.mutate(k.id)}>Revoke</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <NewKeyDialog scopes={scopes} onClose={() => setCreating(false)} onCreated={(key) => (setCreating(false), setShown(key))} />}
      {shown && <ShowOnce title="Your new API key" value={shown} onClose={() => setShown(null)} />}
    </section>
  );
}

function NewKeyDialog({ scopes, onClose, onCreated }: { scopes: { id: string; label: string }[]; onClose: () => void; onCreated: (key: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set(["customers:read"]));
  const [expires, setExpires] = useState("");
  const create = useMutation({
    mutationFn: () => developerApi.createKey({ name: name.trim(), scopes: [...picked], expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null }),
    onSuccess: (k) => (void qc.invalidateQueries({ queryKey: ["developers", "keys"] }), onCreated(k.key)),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>New API key</DialogTitle></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => (e.preventDefault(), name.trim().length >= 2 && picked.size && create.mutate())}>
          <div><Label htmlFor="k-name">Name</Label><Input id="k-name" value={name} maxLength={60} placeholder="e.g. QuickBooks sync" onChange={(e) => setName(e.target.value)} required /></div>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">What it may do</legend>
            {scopes.map((s) => (
              <label key={s.id} className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
                <span><span className="font-mono text-xs">{s.id}</span> · {s.label}</span>
              </label>
            ))}
          </fieldset>
          <div><Label htmlFor="k-exp">Expires (optional)</Label><Input id="k-exp" type="date" value={expires} min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)} onChange={(e) => setExpires(e.target.value)} /></div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={create.isPending || name.trim().length < 2 || !picked.size}>{create.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Create key</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WebhooksSection({ events }: { events: { id: string; label: string }[] }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["developers", "webhooks"], queryFn: developerApi.webhooks });
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [open, setOpen] = useState<WebhookEndpoint | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["developers", "webhooks"] });
  const update = useMutation({
    mutationFn: (a: { id: string; active: boolean }) => developerApi.updateWebhook(a.id, { active: a.active }),
    onSuccess: () => void refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: developerApi.test,
    onSuccess: (r) => (r.ok ? toast.success(`Delivered: HTTP ${r.statusCode} in ${r.ms} ms`) : toast.error(`Not delivered: ${r.error ?? `HTTP ${r.statusCode}`}`)),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rotate = useMutation({
    mutationFn: developerApi.rotateSecret,
    onSuccess: (r) => setSecret(r.secret),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: developerApi.deleteWebhook,
    onSuccess: () => (toast.success("Webhook removed"), refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Webhook className="h-5 w-5" /> Webhooks</h2>
        <GuideLink guide="webhooks" about="Webhooks" />
        <Button onClick={() => setCreating(true)}><Plus className="mr-1 h-4 w-4" /> Add endpoint</Button>
      </div>
      {list.isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : !list.data?.length ? (
        <p className="text-sm text-muted-foreground">No endpoints yet. Add an https:// address and pick the events it should receive.</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.data.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="truncate font-mono text-sm">{w.url}</p>
                <p className="text-xs text-muted-foreground">{w.description ? `${w.description} · ` : ""}{w.events.join(", ")}</p>
                {w.disabledReason && <p className="text-xs text-danger">{w.disabledReason}</p>}
                {!w.disabledReason && w.consecutiveFailures > 0 && <p className="text-xs text-danger">{w.consecutiveFailures} failed deliveries in a row</p>}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <label className="mr-2 flex items-center gap-2 text-xs"><Switch checked={w.active} onCheckedChange={(v) => update.mutate({ id: w.id, active: v })} /> {w.active ? "On" : "Off"}</label>
                <Button size="sm" variant="outline" onClick={() => test.mutate(w.id)} disabled={test.isPending}><Send className="mr-1 h-3 w-3" />Test</Button>
                <Button size="sm" variant="ghost" onClick={() => setOpen(w)}>Deliveries</Button>
                <Button size="sm" variant="ghost" onClick={() => confirm("Make a new signing secret? The old one stops working at once.") && rotate.mutate(w.id)}><RotateCw className="mr-1 h-3 w-3" />New secret</Button>
                <Button size="sm" variant="ghost" className="text-danger" aria-label="Remove endpoint" onClick={() => confirm("Remove this webhook endpoint?") && del.mutate(w.id)}><Trash2 className="h-3 w-3" /></Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {creating && <NewWebhookDialog events={events} onClose={() => setCreating(false)} onCreated={(s) => (setCreating(false), setSecret(s), void refresh())} />}
      {secret && <ShowOnce title="Signing secret" value={secret} onClose={() => setSecret(null)} />}
      {open && <DeliveriesSheet endpoint={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

function NewWebhookDialog({ events, onClose, onCreated }: { events: { id: string; label: string }[]; onClose: () => void; onCreated: (secret: string) => void }) {
  const [url, setUrl] = useState("https://");
  const [description, setDescription] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set(["payment.received"]));
  const create = useMutation({
    mutationFn: () => developerApi.createWebhook({ url: url.trim(), description: description.trim() || null, events: [...picked] }),
    onSuccess: (w) => onCreated(w.secret),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const valid = /^https:\/\/[^\s/]+\.[^\s]+/.test(url.trim()) && picked.size > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add webhook endpoint</DialogTitle></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => (e.preventDefault(), valid && create.mutate())}>
          <div><Label htmlFor="w-url">URL</Label><Input id="w-url" type="url" value={url} maxLength={500} onChange={(e) => setUrl(e.target.value)} required /></div>
          <div><Label htmlFor="w-desc">Description (optional)</Label><Input id="w-desc" value={description} maxLength={120} onChange={(e) => setDescription(e.target.value)} /></div>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">Events</legend>
            {events.map((ev) => (
              <label key={ev.id} className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={picked.has(ev.id)} onChange={() => toggle(ev.id)} />
                <span><span className="font-mono text-xs">{ev.id}</span> · {ev.label}</span>
              </label>
            ))}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!valid || create.isPending}>{create.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Add endpoint</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeliveriesSheet({ endpoint, onClose }: { endpoint: WebhookEndpoint; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["developers", "deliveries", endpoint.id], queryFn: () => developerApi.deliveries(endpoint.id), refetchInterval: 10_000 });
  const again = useMutation({
    mutationFn: developerApi.redeliver,
    onSuccess: () => (toast.success("Queued: it goes out within a few seconds"), qc.invalidateQueries({ queryKey: ["developers", "deliveries", endpoint.id] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader><SheetTitle>Deliveries</SheetTitle></SheetHeader>
        <p className="mb-3 break-all font-mono text-xs text-muted-foreground">{endpoint.url}</p>
        {q.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : !q.data?.length ? (
          <p className="text-sm text-muted-foreground">Nothing sent yet. Use Test to send a ping.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {q.data.map((d) => (
              <li key={d.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <button className="text-left" onClick={() => setOpen(open === d.id ? null : d.id)}>
                    <span className="font-mono text-xs">{d.event}</span>{" "}
                    <span className={`rounded px-1.5 py-0.5 text-[11px] ${d.status === "delivered" ? "bg-success-soft text-success" : d.status === "failed" ? "bg-danger-soft text-danger" : "bg-muted"}`}>{d.status}</span>
                    <span className="ml-2 text-xs text-muted-foreground">{formatDateTime(d.createdAt)} · {d.attempts} {d.attempts === 1 ? "try" : "tries"}{d.lastStatusCode ? ` · HTTP ${d.lastStatusCode}` : ""}</span>
                  </button>
                  {d.status !== "pending" && <Button size="sm" variant="ghost" onClick={() => again.mutate(d.id)}>Send again</Button>}
                </div>
                {d.lastError && d.status !== "delivered" && <p className="text-xs text-danger">{d.lastError}{d.nextAttemptAt && ` · next try ${formatDateTime(d.nextAttemptAt)}`}</p>}
                {open === d.id && <pre className="mt-2 max-h-64 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(d.payload, null, 2)}</pre>}
              </li>
            ))}
          </ul>
        )}
      </SheetContent>
    </Sheet>
  );
}

const VERIFY_SNIPPET = `// Node.js: verify a NetPort webhook (use the raw request body)
import crypto from "node:crypto";

function verify(rawBody, header, secret) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const age = Math.abs(Date.now() / 1000 - Number(parts.t));
  if (age > 300) return false; // older than 5 minutes: possible replay
  const expected = crypto.createHmac("sha256", secret).update(\`\${parts.t}.\${rawBody}\`).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1 ?? ""));
}
// header: req.headers["netport-signature"]; answer 2xx within 10 seconds.`;

function Reference() {
  const curl = `curl ${PUBLIC_API_BASE}/customers?limit=10 \\\n  -H "Authorization: Bearer np_live_..."`;
  const rows: [string, string, string][] = [
    ["GET", "/me", "Which ISP and scopes the key has"],
    ["GET", "/customers?search=&status=&updated_since=&page=&limit=", "customers:read"],
    ["POST", "/customers", "customers:write · {name, phone, email?, address?, area?, plan_id?} · sends the set-password link"],
    ["GET", "/customers/{id or account number}", "customers:read · includes package and balance"],
    ["PATCH", "/customers/{id or account number}", "customers:write · name, email, address, area"],
    ["GET", "/plans", "plans:read"],
    ["GET", "/payments?from=&to=&status=&customer_id=", "payments:read"],
    ["POST", "/payments", "payments:write · {customer_id, amount, method: mpesa|bank|cash, reference?, paid_at?} · waits for staff approval; add \"credit\": true with payments:credit to credit at once. Send an Idempotency-Key header."],
    ["GET", "/invoices?status=&customer_id=", "invoices:read"],
    ["GET", "/tickets?status=&customer_id=", "tickets:read"],
    ["POST", "/tickets", "tickets:write · {customer_id, subject, description, category?}"],
  ];
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-5 text-sm">
      <h2 className="text-lg font-semibold">API reference</h2>
      <div className="flex flex-wrap items-center gap-2">
        <span>Base URL:</span>
        <code className="rounded bg-muted px-2 py-1 font-mono text-xs">{PUBLIC_API_BASE}</code>
        <CopyButton text={PUBLIC_API_BASE} />
      </div>
      <p>Send the key in the <code className="font-mono text-xs">Authorization: Bearer</code> header. Responses are JSON; lists come as <code className="font-mono text-xs">{"{ data, meta: { page, limit, total, has_more } }"}</code>, up to 100 per page. Each key may make 300 requests a minute (see the <code className="font-mono text-xs">X-RateLimit-*</code> headers). Amounts are whole shillings; times are ISO 8601 UTC.</p>
      <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{curl}</pre>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-xs">
          <tbody>
            {rows.map(([m, p, d]) => (
              <tr key={m + p} className="border-t border-border">
                <td className="py-1.5 pr-2 font-mono font-semibold">{m}</td>
                <td className="pr-2 font-mono">/v1{p}</td>
                <td className="text-muted-foreground">{d}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="pt-2 font-semibold">Webhooks</h3>
      <p>
        Each event is a POST with a JSON body <code className="font-mono text-xs">{"{ id, type, created_at, data }"}</code> and the headers <code className="font-mono text-xs">NetPort-Signature</code>, <code className="font-mono text-xs">NetPort-Event</code> and <code className="font-mono text-xs">NetPort-Event-Id</code>. Answer with any 2xx within 10 seconds. Failed deliveries are retried for about 3 days (after 1, 5 and 30 minutes, then 2, 6, 12 and 24 hours). The same event can arrive twice, so use its <code className="font-mono text-xs">id</code> to skip duplicates.
      </p>
      <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{VERIFY_SNIPPET}</pre>
    </section>
  );
}
