import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CheckCircle2, ChevronDown, Inbox, Pencil, Plus, Radio, Send, Settings2, Trash2, XCircle } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { CopyButton } from "@/components/admin/network/CopyButton";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorMessage } from "@/lib/api";
import { MESSAGES_KEY, messagesApi } from "@/lib/messages-api";
import { toast } from "@/hooks/use-toast";
import {
  SENDER_STATUS_LABEL,
  SMS_ROUTE_CLASSES,
  smsGatewaysApi,
  type GatewayTestResult,
  type InboundSms,
  type SenderIdStatus,
  type SmsGateway,
  type SmsRouteClass,
} from "@/lib/sms-gateways-api";
import { SectionHeader } from "./SectionHeader";
import { SmsGatewayDialog } from "./SmsGatewayDialog";

const KEY = ["admin", "sms-gateways"] as const;
const CLASS_LABEL = Object.fromEntries(SMS_ROUTE_CLASSES.map((c) => [c.value, c.label])) as Record<SmsRouteClass, string>;
const ACTION_LABEL: Record<InboundSms["action"], string> = {
  opt_out: "Opted out of offers",
  opt_in: "Opted back in",
  balance: "Asked for balance",
  help: "Asked for help",
  unknown_sender: "Unknown number",
  ignored: "No action",
};

function gatewayState(g: SmsGateway): { label: string; tone: "success" | "warning" | "danger" | "neutral" } {
  if (!g.verifiedAt) return { label: "Needs a test SMS", tone: "warning" };
  if (!g.isActive) return { label: "Off", tone: "neutral" };
  const resting = g.health?.cooldownUntil && new Date(g.health.cooldownUntil) > new Date();
  if (resting) return { label: "Resting after failures", tone: "danger" };
  if (g.health && !g.health.ok) return { label: "Last send failed", tone: "warning" };
  return { label: "Sending", tone: "success" };
}

/**
 * The ISP's own SMS providers (§18): tried in order for the message types they carry, with
 * NetPort's provider as the safety net when allowed. Every attempt shows in the delivery log.
 */
export function SmsGatewaysSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: [...MESSAGES_KEY, "settings"], queryFn: messagesApi.settings });
  const { data: gateways, isLoading } = useQuery({ queryKey: KEY, queryFn: smsGatewaysApi.list });
  const [editing, setEditing] = useState<SmsGateway | null | "new">(null);
  const [settingsFor, setSettingsFor] = useState<SmsGateway | null>(null);
  const [testFor, setTestFor] = useState<SmsGateway | null>(null);
  const [deleting, setDeleting] = useState<SmsGateway | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof smsGatewaysApi.update>[1] }) => smsGatewaysApi.update(id, patch),
    onSuccess: () => void refresh(),
    onError: (e) => toast({ title: "Couldn't update the gateway", description: errorMessage(e), variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => smsGatewaysApi.remove(id),
    onSuccess: () => {
      void refresh();
      setDeleting(null);
      toast({ title: "Gateway removed" });
    },
    onError: (e) => toast({ title: "Couldn't remove the gateway", description: errorMessage(e), variant: "destructive" }),
  });
  const fallback = useMutation({
    mutationFn: (v: boolean) => messagesApi.saveSettings({ platformFallback: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: MESSAGES_KEY });
      void qc.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });

  /** Swap priorities with the neighbour so the order is explicit and stable. */
  const move = (i: number, dir: -1 | 1) => {
    const list = gateways ?? [];
    const a = list[i];
    const b = list[i + dir];
    if (!a || !b) return;
    const pa = a.priority === b.priority ? a.priority + dir : b.priority;
    update.mutate({ id: a.id, patch: { priority: Math.max(0, pa) } });
    update.mutate({ id: b.id, patch: { priority: Math.max(0, a.priority) } });
  };

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SectionHeader icon={Radio} guide="gateways" title="Your SMS gateways" subtitle="Send through your own SMS provider. Tried top to bottom for the messages each one carries." />
        <Button size="sm" onClick={() => setEditing("new")} disabled={(gateways?.length ?? 0) >= 8}>
          <Plus className="mr-1 h-4 w-4" /> Add gateway
        </Button>
      </div>

      <div className="mt-4 space-y-3">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!isLoading && gateways?.length === 0 && (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            No gateway yet: all SMS go through NetPort and are paid from your message balance. Add your own provider to use your own rates and sender ID.
          </p>
        )}
        {gateways?.map((g, i) => {
          const st = gatewayState(g);
          return (
            <div key={g.id} className="rounded-lg border border-border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-mono text-muted-foreground">#{i + 1}</span>
                    <p className="font-semibold">{g.name}</p>
                    <StatusBadge status="gateway" label={st.label} tone={st.tone} />
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {g.providerName}
                    {g.senderId ? ` · sender ${g.senderId} (${SENDER_STATUS_LABEL[g.senderIdStatus].toLowerCase()})` : ""}
                    {g.health?.latencyMs != null ? ` · last reply ${g.health.latencyMs} ms` : ""}
                  </p>
                  {g.health && !g.health.ok && g.health.error && <p className="mt-1 text-xs text-danger">{g.health.error}</p>}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {g.classes.map((c) => (
                      <Badge key={c} variant="secondary" className="font-normal">
                        {CLASS_LABEL[c]}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon" aria-label="Move up" disabled={i === 0 || update.isPending} onClick={() => move(i, -1)}>
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="icon" aria-label="Move down" disabled={i === (gateways?.length ?? 0) - 1 || update.isPending} onClick={() => move(i, 1)}>
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <label className="ml-2 flex items-center gap-2 text-xs text-muted-foreground" title={g.verifiedAt ? "" : "Send a test SMS first"}>
                    <Switch
                      checked={g.isActive}
                      disabled={!g.verifiedAt || update.isPending}
                      onCheckedChange={(v) => update.mutate({ id: g.id, patch: { isActive: v } })}
                      aria-label={`${g.name} on or off`}
                    />
                  </label>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant={g.verifiedAt ? "outline" : "default"} onClick={() => setTestFor(g)}>
                  <Send className="mr-1 h-3.5 w-3.5" /> Send test SMS
                </Button>
                <Button size="sm" variant="outline" onClick={() => setSettingsFor(g)}>
                  <Settings2 className="mr-1 h-3.5 w-3.5" /> Settings
                </Button>
                <Button size="sm" variant="outline" onClick={() => setEditing(g)}>
                  <Pencil className="mr-1 h-3.5 w-3.5" /> Connection
                </Button>
                <Button size="sm" variant="ghost" className="text-danger hover:text-danger" onClick={() => setDeleting(g)}>
                  <Trash2 className="mr-1 h-3.5 w-3.5" /> Remove
                </Button>
              </div>
              {g.webhooks && (g.supportsInbound || g.supportsDeliveryReports) && (
                <Collapsible className="mt-3">
                  <CollapsibleTrigger className="flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                    Addresses to give {g.providerName} <ChevronDown className="h-3 w-3" />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-2 space-y-2 rounded-lg bg-surface-sunken p-3 text-xs">
                    {g.supportsInbound && <WebhookRow label="Replies (STOP, BAL, HELP)" url={g.webhooks.inbound} />}
                    {g.supportsDeliveryReports && <WebhookRow label="Delivery reports" url={g.webhooks.deliveryReports} />}
                    <p className="text-muted-foreground">These addresses are secret to your account. If one leaks, remove and re-add the gateway to get new ones.</p>
                  </CollapsibleContent>
                </Collapsible>
              )}
            </div>
          );
        })}

        <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-sunken p-4">
          <div>
            <p className="font-semibold">Fall back to NetPort when your gateways fail</p>
            <p className="text-xs text-muted-foreground">
              Sign-in codes and receipts still arrive if your provider is down. Messages sent this way are paid from your message balance.
            </p>
          </div>
          <Switch checked={settings.data?.platformFallback ?? true} disabled={!settings.data || fallback.isPending} onCheckedChange={(v) => fallback.mutate(v)} aria-label="Fall back to NetPort" />
        </div>

        <InboundList />
      </div>

      <SmsGatewayDialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} gateway={editing === "new" ? null : editing} onSaved={() => void refresh()} />
      <GatewaySettingsDialog gateway={settingsFor} onClose={() => setSettingsFor(null)} onSaved={() => void refresh()} />
      <GatewayTestDialog gateway={testFor} onClose={() => setTestFor(null)} onDone={() => void refresh()} />
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>Its keys are deleted. Messages it carried go to your next gateway, or to NetPort if fallback is on.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction className="bg-danger text-danger-foreground hover:opacity-90" onClick={() => deleting && remove.mutate(deleting.id)}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}

function WebhookRow({ label, url }: { label: string; url: string }) {
  return (
    <div>
      <p className="mb-1 font-medium">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded border border-border bg-background px-2 py-1">{url}</code>
        <CopyButton text={url} variant="outline" />
      </div>
    </div>
  );
}

function GatewaySettingsDialog({ gateway, onClose, onSaved }: { gateway: SmsGateway | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [classes, setClasses] = useState<SmsRouteClass[]>([]);
  const [status, setStatus] = useState<SenderIdStatus>("unknown");
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (gateway && loadedFor !== gateway.id) {
    setLoadedFor(gateway.id);
    setName(gateway.name);
    setClasses(gateway.classes);
    setStatus(gateway.senderIdStatus);
  }
  const save = useMutation({
    mutationFn: () => smsGatewaysApi.update(gateway!.id, { name: name.trim(), classes, senderIdStatus: status }),
    onSuccess: () => {
      onSaved();
      onClose();
      setLoadedFor(null);
      toast({ title: "Gateway settings saved" });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <Dialog
      open={!!gateway}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
          setLoadedFor(null);
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Gateway settings</DialogTitle>
          <DialogDescription>These don't change how it connects, so it stays switched on.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="gs-name">Name</Label>
            <Input id="gs-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </div>
          <div className="space-y-1.5">
            <Label>Is the sender ID registered with the networks?</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as SenderIdStatus)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(SENDER_STATUS_LABEL) as SenderIdStatus[]).map((s) => (
                  <SelectItem key={s} value={s}>
                    {SENDER_STATUS_LABEL[s]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Use it for</legend>
            {SMS_ROUTE_CLASSES.map((c) => (
              <label key={c.value} className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={classes.includes(c.value)}
                  onCheckedChange={(v) => setClasses((cur) => (v ? [...new Set([...cur, c.value])] : cur.filter((x) => x !== c.value)))}
                />
                <span>
                  {c.label} <span className="text-xs text-muted-foreground">— {c.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || name.trim().length < 2 || classes.length === 0}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function GatewayTestDialog({ gateway, onClose, onDone }: { gateway: SmsGateway | null; onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [result, setResult] = useState<GatewayTestResult | null>(null);
  const test = useMutation({
    mutationFn: () => smsGatewaysApi.test(gateway!.id, to.trim()),
    onSuccess: (r) => {
      setResult(r);
      onDone();
    },
    onError: (e) => toast({ title: "Couldn't send the test", description: errorMessage(e), variant: "destructive" }),
  });
  const close = () => {
    setResult(null);
    onClose();
  };
  return (
    <Dialog open={!!gateway} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send a test SMS through “{gateway?.name}”</DialogTitle>
          <DialogDescription>Only this gateway is used. If it gets through, the gateway is verified{gateway?.verifiedAt ? "" : " and switched on"}.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="gt-to">Your phone number</Label>
          <Input id="gt-to" inputMode="tel" value={to} onChange={(e) => setTo(e.target.value)} placeholder="0712 345 678" />
        </div>
        {result && (
          <div className={`space-y-1 rounded-lg border p-3 text-sm ${result.ok ? "border-success bg-success-soft" : "border-danger bg-danger-soft"}`} role="status">
            <p className="flex items-center gap-2 font-semibold">
              {result.ok ? <CheckCircle2 className="h-4 w-4 text-success" /> : <XCircle className="h-4 w-4 text-danger" />}
              {result.ok ? (result.activated ? "Sent. The gateway is verified and switched on." : "Sent. Check your phone.") : `Not sent: ${result.reason ?? "the provider refused it"}`}
            </p>
            <p className="text-xs text-muted-foreground">
              {result.httpStatus ? `HTTP ${result.httpStatus} · ` : ""}
              {result.latencyMs} ms{result.providerMessageId ? ` · message ID ${result.providerMessageId}` : ""}
            </p>
            {result.response && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-background p-2 text-[11px]">{result.response}</pre>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Close
          </Button>
          <Button onClick={() => test.mutate()} disabled={test.isPending || to.replace(/\D/g, "").length < 9}>
            <Send className="mr-1 h-4 w-4" />
            {test.isPending ? "Sending…" : result ? "Send again" : "Send test"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InboundList() {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: [...KEY, "inbound"], queryFn: () => smsGatewaysApi.inbound(1), enabled: open });
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full items-center justify-between rounded-lg border border-dashed border-border px-4 py-3 text-left text-sm font-semibold text-muted-foreground hover:bg-muted/40">
        <span className="flex items-center gap-2">
          <Inbox className="h-4 w-4" /> Replies from customers
        </span>
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2">
        {!data?.data.length ? (
          <p className="px-1 text-xs text-muted-foreground">No replies yet. Customers can reply STOP, START, BAL or HELP.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {data.data.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  <span className="font-mono text-xs">{m.from}</span> <span className="text-muted-foreground">“{m.text.slice(0, 60)}”</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {ACTION_LABEL[m.action]} · {new Date(m.createdAt).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
