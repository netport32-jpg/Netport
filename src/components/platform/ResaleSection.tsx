import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Loader2, Plus, Send, Trash2, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { errorMessage } from "@/lib/api";
import { formatCurrency } from "@/lib/format";
import { resaleApi, type PlatformSmsProvider } from "@/lib/platform-api";
import { toast } from "@/hooks/use-toast";

/** Two decimals for small figures (a few shillings of profit is still real money at this scale). */
const kes = (n: number) => (Math.abs(n) < 1_000 ? `KES ${n.toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : formatCurrency(n));

/** NetPort's own SMS providers: tried cheapest-first (by order), failing over down the list, Africa's Talking last. */
export function SmsProvidersCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["platform", "sms-providers"], queryFn: resaleApi.listProviders });
  const [editing, setEditing] = useState<PlatformSmsProvider | "new" | null>(null);
  const [testTo, setTestTo] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["platform", "sms-providers"] });
  const fail = (e: unknown) => toast({ title: "That didn't work", description: errorMessage(e), variant: "destructive" });

  const toggle = useMutation({ mutationFn: (g: PlatformSmsProvider) => resaleApi.updateProvider(g.id, { enabled: !g.enabled }), onSuccess: refresh, onError: fail });
  const move = useMutation({ mutationFn: (v: { id: string; priority: number }) => resaleApi.updateProvider(v.id, { priority: v.priority }), onSuccess: refresh, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => resaleApi.removeProvider(id), onSuccess: refresh, onError: fail });
  const test = useMutation({
    mutationFn: (id: string) => resaleApi.testProvider(id, testTo),
    onSuccess: (r) => {
      refresh();
      toast(r.ok ? { title: "Test SMS sent" } : { title: "Provider refused the test", description: r.error ?? undefined, variant: "destructive" });
    },
    onError: fail,
  });

  const rows = q.data?.gateways ?? [];
  return (
    <article className="rounded-2xl border border-border/60 bg-card p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold">NetPort's SMS providers</h2>
          <p className="text-sm text-muted-foreground">
            Messages ISPs buy from you go through the first working provider, then the next. {q.data ? `${q.data.fallback === "africastalking" ? "Africa's Talking" : q.data.fallback} is the last resort.` : ""} Put the cheapest first and enter what each charges you, so profit is exact.
          </p>
        </div>
        <Button size="sm" onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" />Add provider</Button>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">No providers yet: every resold SMS goes through Africa's Talking. Add Texin or TalkSasa to buy cheaper.</p>
      ) : (
        <>
          <div className="mb-3 flex items-end gap-2">
            <div className="w-48"><Label htmlFor="sms-test-to">Test number</Label><Input id="sms-test-to" className="mt-1" inputMode="tel" placeholder="0712345678" value={testTo} onChange={(e) => setTestTo(e.target.value)} /></div>
          </div>
          <Table>
            <TableHeader>
              <TableRow><TableHead>Order</TableHead><TableHead>Provider</TableHead><TableHead>Costs you</TableHead><TableHead>State</TableHead><TableHead>On</TableHead><TableHead /></TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((g, i) => (
                <TableRow key={g.id}>
                  <TableCell className="whitespace-nowrap">
                    <span className="mr-1 tabular-nums">{i + 1}</span>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Move up" disabled={i === 0} onClick={() => move.mutate({ id: g.id, priority: Math.max(1, rows[i - 1].priority - 1) })}><ArrowUp className="h-3.5 w-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move.mutate({ id: g.id, priority: rows[i + 1].priority + 1 })}><ArrowDown className="h-3.5 w-3.5" /></Button>
                  </TableCell>
                  <TableCell>
                    <button type="button" className="text-left font-medium hover:underline" onClick={() => setEditing(g)}>{g.name}</button>
                    <p className="text-xs text-muted-foreground">{g.providerName}{g.senderId ? ` · sender ${g.senderId}` : ""}{g.secretsHint ? ` · key …${g.secretsHint}` : ""}</p>
                  </TableCell>
                  <TableCell className="tabular-nums">KES {g.costKesPerSegment.toFixed(2)}/SMS</TableCell>
                  <TableCell className="text-xs">
                    {g.resting ? <span className="text-warning">Resting after {g.consecutiveFailures} failures</span> : g.lastError && g.consecutiveFailures > 0 ? <span className="text-destructive">{g.lastError}</span> : <span className="text-success">Working</span>}
                  </TableCell>
                  <TableCell><Switch checked={g.enabled} onCheckedChange={() => toggle.mutate(g)} aria-label={`Use ${g.name}`} /></TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    <Button size="sm" variant="outline" disabled={!testTo || test.isPending} onClick={() => test.mutate(g.id)}><Send className="mr-1 h-3.5 w-3.5" />Test</Button>
                    <Button size="icon" variant="ghost" aria-label={`Remove ${g.name}`} onClick={() => remove.mutate(g.id)}><Trash2 className="h-4 w-4" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
      {editing && q.data && (
        <ProviderDialog
          catalog={q.data.catalog}
          current={editing === "new" ? null : editing}
          nextPriority={(rows.at(-1)?.priority ?? 0) + 10}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
    </article>
  );
}

function ProviderDialog({
  catalog,
  current,
  nextPriority,
  onClose,
  onSaved,
}: {
  catalog: { key: string; name: string; fields: { key: string; label: string; secret: boolean; required: boolean; help?: string }[]; senderRequired: boolean }[];
  current: PlatformSmsProvider | null;
  nextPriority: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const usable = catalog.filter((c) => c.key !== "custom");
  const [provider, setProvider] = useState(current?.provider ?? "texin");
  const [cost, setCost] = useState(String(current?.costKesPerSegment ?? ""));
  const [sender, setSender] = useState(current?.senderId ?? "");
  const [config, setConfig] = useState<Record<string, string>>(current?.config ?? {});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const preset = usable.find((c) => c.key === provider);
  const save = useMutation({
    mutationFn: () => {
      const body = { provider, costKesPerSegment: Number(cost) || 0, senderId: sender.trim() || null, config, secrets };
      return current ? resaleApi.updateProvider(current.id, body) : resaleApi.addProvider({ ...body, priority: nextPriority });
    },
    onSuccess: () => {
      toast({ title: "Provider saved", description: "Send a test SMS before relying on it." });
      onSaved();
    },
    onError: (e) => toast({ title: "Not saved", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{current ? `Edit ${current.name}` : "Add an SMS provider"}</DialogTitle></DialogHeader>
        <form id="sms-provider-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="space-y-1">
            <Label>Provider</Label>
            <Select value={provider} onValueChange={setProvider} disabled={!!current}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{usable.map((c) => <SelectItem key={c.key} value={c.key}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {preset?.fields.map((f) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={`f-${f.key}`}>{f.label}{f.required ? "" : " (optional)"}</Label>
              <Input
                id={`f-${f.key}`}
                type={f.secret ? "password" : "text"}
                autoComplete="off"
                placeholder={f.secret && current?.secretsHint ? `Saved (…${current.secretsHint}); leave blank to keep` : undefined}
                value={f.secret ? (secrets[f.key] ?? "") : (config[f.key] ?? "")}
                onChange={(e) => (f.secret ? setSecrets((s) => ({ ...s, [f.key]: e.target.value })) : setConfig((c) => ({ ...c, [f.key]: e.target.value })))}
                required={f.required && !(f.secret && current?.secretsHint)}
              />
              {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
            </div>
          ))}
          <div className="space-y-1">
            <Label htmlFor="sms-sender">Sender ID{preset?.senderRequired ? "" : " (optional)"}</Label>
            <Input id="sms-sender" value={sender} onChange={(e) => setSender(e.target.value)} required={preset?.senderRequired} maxLength={20} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="sms-cost">What it charges you per SMS (KES)</Label>
            <Input id="sms-cost" type="number" step="0.01" min={0} value={cost} onChange={(e) => setCost(e.target.value)} placeholder="e.g. 0.25" required />
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="sms-provider-form" disabled={save.isPending}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Revenue, what it cost NetPort, and profit, on resold SMS and assistant credit. */
export function ResaleProfitCard() {
  const [days, setDays] = useState("30");
  const q = useQuery({ queryKey: ["platform", "resale-profit", days], queryFn: () => resaleApi.profit(Number(days)) });
  const d = q.data;
  const tile = (label: string, v: { revenueKes: number; costKes: number; profitKes: number }, note: string) => (
    <div className="rounded-xl border border-border p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{kes(v.profitKes)}</p>
      <p className="text-xs text-muted-foreground">profit on {kes(v.revenueKes)} sold, {kes(v.costKes)} cost{v.revenueKes > 0 ? ` · ${Math.round((v.profitKes / v.revenueKes) * 100)}% margin` : ""}</p>
      <p className="mt-1 text-xs text-muted-foreground">{note}</p>
    </div>
  );
  return (
    <article className="rounded-2xl border border-border/60 bg-card p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-display text-lg font-bold"><TrendingUp className="h-5 w-5 text-primary" />Resale profit</h2>
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-36" aria-label="Period"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="7">Last 7 days</SelectItem>
            <SelectItem value="30">Last 30 days</SelectItem>
            <SelectItem value="90">Last 90 days</SelectItem>
            <SelectItem value="365">Last year</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {!d ? (
        <Skeleton className="h-32 w-full" />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            {tile("SMS", d.sms, `${d.sms.segments.toLocaleString("en-KE")} SMS sold. Cost is only counted for providers with a price set.`)}
            {tile("Assistant (AI)", d.ai, `Charged at ${d.ai.markup}× the model price, at KES ${d.ai.kesPerUsd} per US$.`)}
          </div>
          <p className="text-sm text-muted-foreground">
            Cash received for credits: SMS {kes(d.cashInKes.sms_credits?.amountKes ?? 0)} ({d.cashInKes.sms_credits?.payments ?? 0} payments), assistant {kes(d.cashInKes.ai_credits?.amountKes ?? 0)} ({d.cashInKes.ai_credits?.payments ?? 0}).
          </p>
          {d.sms.providers.length > 0 && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">SMS by provider</h3>
              <Table>
                <TableHeader><TableRow><TableHead>Provider</TableHead><TableHead className="text-right">Messages</TableHead><TableHead className="text-right">SMS</TableHead><TableHead className="text-right">Cost</TableHead></TableRow></TableHeader>
                <TableBody>
                  {d.sms.providers.map((p) => (
                    <TableRow key={p.provider}><TableCell>{p.provider}</TableCell><TableCell className="text-right tabular-nums">{p.messages.toLocaleString("en-KE")}</TableCell><TableCell className="text-right tabular-nums">{p.segments.toLocaleString("en-KE")}</TableCell><TableCell className="text-right tabular-nums">{kes(p.cost)}</TableCell></TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {[...d.sms.tenants, ...d.ai.tenants].length > 0 && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">By ISP</h3>
              <Table>
                <TableHeader><TableRow><TableHead>ISP</TableHead><TableHead className="text-right">SMS profit</TableHead><TableHead className="text-right">AI profit</TableHead></TableRow></TableHeader>
                <TableBody>
                  {[...new Set([...d.sms.tenants, ...d.ai.tenants].map((t) => t.tenantId))].slice(0, 25).map((id) => {
                    const s = d.sms.tenants.find((t) => t.tenantId === id);
                    const a = d.ai.tenants.find((t) => t.tenantId === id);
                    return (
                      <TableRow key={id}><TableCell>{s?.name ?? a?.name}</TableCell><TableCell className="text-right tabular-nums">{s ? kes(s.profitKes) : "–"}</TableCell><TableCell className="text-right tabular-nums">{a ? kes(a.profitKes) : "–"}</TableCell></TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
