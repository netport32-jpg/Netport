import { useMemo, useRef, useState } from "react";
import { WhatsappNoticesSection } from "@/components/admin/WhatsappNoticesSection";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Eye, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { adminApi, type MessageTemplate } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { cn } from "@/lib/utils";

const EVENT_LABEL: Record<string, string> = {
  payment_success: "Payment success",
  payment_failed: "Payment failed",
  renewal_reminder_7d: "Renewal reminder (7 days)",
  renewal_reminder_5d: "Renewal reminder (5 days)",
  renewal_reminder_2d: "Renewal reminder (2 days)",
  renewal_reminder_3d: "Renewal reminder (3 days)",
  renewal_reminder_1d: "Renewal reminder (1 day)",
  expiry_today: "Expiry today",
  expiry_1d_ago: "1 day after it ended",
  expiry_3d_ago: "3 days after it ended",
  service_suspended: "Service suspended",
  service_restored: "Service restored",
  outage: "Outage",
  ticket_update: "Ticket update",
  broadcast: "Custom / broadcast",
};

const TEMPLATE_VARS = ["name", "plan", "amount", "account", "paybill", "due_date"] as const;

export default function AdminTemplatesPage() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const canEdit = can("templates.manage");
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["message-templates"],
    queryFn: () => adminApi.listMessageTemplates(),
  });
  const [edit, setEdit] = useState<MessageTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftChannel, setDraftChannel] = useState<"in_app" | "sms">("in_app");
  const [preview, setPreview] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  const byEvent = useMemo(() => {
    const map = new Map<string, MessageTemplate[]>();
    for (const t of data ?? []) {
      const list = map.get(t.eventKey) ?? [];
      list.push(t);
      map.set(t.eventKey, list);
    }
    // Put custom broadcasts first for discoverability
    const entries = [...map.entries()];
    entries.sort(([a], [b]) => {
      if (a === "broadcast") return -1;
      if (b === "broadcast") return 1;
      return a.localeCompare(b);
    });
    return entries;
  }, [data]);

  const insertVar = (key: string) => {
    const token = `{{${key}}}`;
    const el = bodyRef.current;
    if (!el) {
      setDraft((d) => `${d}${token}`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + token + draft.slice(end);
    setDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const save = useMutation({
    mutationFn: () =>
      adminApi.updateMessageTemplate(edit!.id, {
        body: draft,
        active: edit!.active,
        ...(edit!.eventKey === "broadcast" ? { name: draftName } : {}),
      }),
    onSuccess: () => {
      toast({ title: "Template saved" });
      qc.invalidateQueries({ queryKey: ["message-templates"] });
      setEdit(null);
      setPreview(null);
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });

  const create = useMutation({
    mutationFn: () =>
      adminApi.createMessageTemplate({ name: draftName, body: draft, channel: draftChannel }),
    onSuccess: () => {
      toast({ title: "Template created" });
      qc.invalidateQueries({ queryKey: ["message-templates"] });
      setCreating(false);
      setPreview(null);
    },
    onError: (e) => toast({ title: "Couldn't create", description: errorMessage(e), variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: () => adminApi.deleteMessageTemplate(edit!.id),
    onSuccess: () => {
      toast({ title: "Template deleted" });
      qc.invalidateQueries({ queryKey: ["message-templates"] });
      setEdit(null);
    },
    onError: (e) => toast({ title: "Couldn't delete", description: errorMessage(e), variant: "destructive" }),
  });

  const runPreview = useMutation({
    mutationFn: () => adminApi.previewMessageTemplate({ body: draft }),
    onSuccess: (r) => setPreview(r.preview),
    onError: (e) => toast({ title: "Preview failed", description: errorMessage(e), variant: "destructive" }),
  });

  const openEdit = (t: MessageTemplate) => {
    setEdit(t);
    setCreating(false);
    setDraft(t.body);
    setDraftName(t.name ?? "");
    setPreview(null);
  };

  const openCreate = () => {
    setEdit(null);
    setCreating(true);
    setDraft("Hi {{name}}, ");
    setDraftName("");
    setDraftChannel("in_app");
    setPreview(null);
  };

  const dialogOpen = !!edit || creating;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">Message templates</h1>
          <p className="text-sm text-muted-foreground">
            Edit system event copy or create custom templates for broadcasts. Click a variable chip to insert it.
          </p>
        </div>
        {canEdit && (
          <Button type="button" onClick={openCreate}>
            <Plus className="mr-1 h-4 w-4" /> New template
          </Button>
        )}
      </header>

      <WhatsappNoticesSection canEdit={canEdit} />

      {isLoading ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
      ) : isError ? (
        <p className="text-sm text-destructive">{errorMessage(error)}</p>
      ) : (
        <div className="space-y-4">
          {byEvent.map(([eventKey, rows]) => (
            <article key={eventKey} className="rounded-xl border border-border bg-card p-4 shadow-xs">
              <div className="mb-3 flex items-center gap-2">
                <FileText className="h-4 w-4 text-primary" />
                <h2 className="font-semibold">{EVENT_LABEL[eventKey] ?? eventKey}</h2>
                <Badge variant="outline" className="font-mono text-[10px]">{eventKey}</Badge>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {rows.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => canEdit && openEdit(t)}
                    className={cn(
                      "rounded-lg border border-border bg-surface-sunken p-3 text-left transition-colors",
                      canEdit && "hover:border-primary/40 hover:bg-primary-soft/40",
                      !t.active && "opacity-60",
                    )}
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        {t.name ? t.name : t.channel}
                      </span>
                      <span className="flex items-center gap-2">
                        {t.name && (
                          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{t.channel}</span>
                        )}
                        {!t.active && <span className="text-[10px] text-warning">Inactive</span>}
                      </span>
                    </div>
                    <p className="line-clamp-3 text-sm text-foreground">{t.body}</p>
                  </button>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={(o) => { if (!o) { setEdit(null); setCreating(false); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{creating ? "New custom template" : "Edit template"}</DialogTitle>
            <DialogDescription>
              {creating
                ? "For broadcasts and promos. System event keys stay on the seeded templates."
                : edit
                  ? `${EVENT_LABEL[edit.eventKey] ?? edit.eventKey} · ${edit.channel}`
                  : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {(creating || edit?.eventKey === "broadcast") && (
              <div className="space-y-1.5">
                <Label htmlFor="tpl-name">Name</Label>
                <Input
                  id="tpl-name"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  placeholder="Weekend promo"
                />
              </div>
            )}
            {creating && (
              <div className="space-y-1.5">
                <Label>Channel</Label>
                <Select value={draftChannel} onValueChange={(v) => setDraftChannel(v as "in_app" | "sms")}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="in_app">In-app</SelectItem>
                    <SelectItem value="sms">SMS</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label>Available variables</Label>
              <div className="flex flex-wrap gap-1.5">
                {TEMPLATE_VARS.map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => insertVar(v)}
                    className="rounded-full border border-border bg-surface-sunken px-2.5 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:border-primary hover:bg-primary-soft"
                  >
                    {`{{${v}}}`}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tpl-body">Body</Label>
              <Textarea
                id="tpl-body"
                ref={bodyRef}
                rows={5}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
            </div>
            {edit && (
              <div className="flex items-center justify-between rounded-lg border border-border bg-surface-sunken px-3 py-2">
                <span className="text-sm font-medium">Active</span>
                <Switch
                  checked={edit.active}
                  onCheckedChange={(v) => setEdit({ ...edit, active: v })}
                />
              </div>
            )}
            {preview && (
              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Preview</p>
                <p className="text-sm">{preview}</p>
              </div>
            )}
            <DialogFooter className="gap-2 sm:justify-between">
              <div className="flex gap-2">
                {edit?.eventKey === "broadcast" && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive"
                    disabled={remove.isPending}
                    onClick={() => {
                      if (confirm("Delete this custom template?")) remove.mutate();
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => runPreview.mutate()} disabled={runPreview.isPending}>
                  <Eye className="h-4 w-4" /> Preview
                </Button>
                {creating ? (
                  <Button
                    type="button"
                    onClick={() => create.mutate()}
                    disabled={create.isPending || draftName.trim().length < 2 || draft.trim().length < 3}
                  >
                    {create.isPending ? "Creating…" : "Create"}
                  </Button>
                ) : (
                  <Button type="button" onClick={() => save.mutate()} disabled={save.isPending}>
                    {save.isPending ? "Saving…" : "Save"}
                  </Button>
                )}
              </div>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
