import { useDeferredValue } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Megaphone, Send, AlertTriangle, Tag, Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { adminApi, type Broadcast, type BroadcastSmsStatus } from "@/lib/admin-api";
import { consentApi } from "@/lib/sms-gateways-api";
import { errorMessage } from "@/lib/api";
import { broadcastSchema, type BroadcastInput } from "@/lib/validators";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ui/empty-state";

const TYPE_META = {
  promo: { icon: Tag, color: "text-primary bg-primary/10" },
  outage: { icon: AlertTriangle, color: "text-destructive bg-destructive/10" },
  expiry: { icon: Bell, color: "text-warning bg-warning/15" },
  system: { icon: Megaphone, color: "text-info bg-info/10" },
} as const;

const SMS_STATUS_LABEL: Record<BroadcastSmsStatus, string> = {
  not_requested: "SMS not requested",
  queued: "SMS queued",
  failed: "SMS failed",
};

function smsStatusClass(status: BroadcastSmsStatus) {
  if (status === "failed") return "text-destructive";
  if (status === "queued") return "text-warning";
  return "text-muted-foreground";
}

function broadcastToast(b: Broadcast) {
  const channels = (b.channels ?? ["in_app"]).join(", ");
  const base = `Reached ${b.recipientCount} customers via ${channels}.`;
  if (b.smsStatus === "failed") {
    return {
      title: "Broadcast saved — SMS failed",
      description: b.smsError ? `${base} ${b.smsError}` : base,
      variant: "destructive" as const,
    };
  }
  if (b.smsStatus === "queued") {
    return {
      title: "Broadcast sent — SMS queued",
      description: base,
    };
  }
  return {
    title: "Broadcast sent",
    description: base,
  };
}

export default function AdminBroadcastsPage() {
  const qc = useQueryClient();
  const { data: history, isLoading } = useQuery({ queryKey: ["admin", "broadcasts"], queryFn: adminApi.listBroadcasts });
  const { data: templates } = useQuery({
    queryKey: ["message-templates"],
    queryFn: () => adminApi.listMessageTemplates(),
  });

  const form = useForm<BroadcastInput>({
    resolver: zodResolver(broadcastSchema),
    defaultValues: { type: "promo", title: "", body: "", segment: "all", channels: ["in_app"], templateId: null },
  });

  const titleWatch = form.watch("title");
  const bodyWatch = form.watch("body");
  const channelsWatch = form.watch("channels") ?? ["in_app"];
  const wantsSms = channelsWatch.includes("sms");
  const typeWatch = form.watch("type");
  const segmentWatch = form.watch("segment");
  const smsPreview = `${titleWatch || ""}: ${bodyWatch || ""}`.trim();
  // Who this actually reaches (promotions: only customers who agreed, §7.4) and what it costs.
  const deferredPreview = useDeferredValue(smsPreview);
  const { data: audience } = useQuery({
    queryKey: ["admin", "broadcast-audience", segmentWatch, typeWatch, wantsSms ? deferredPreview : ""],
    queryFn: () => consentApi.audience(segmentWatch, typeWatch, wantsSms && deferredPreview.length > 1 ? deferredPreview : undefined),
    placeholderData: (prev) => prev,
    staleTime: 10_000,
  });

  const send = useMutation({
    mutationFn: (d: BroadcastInput) =>
      adminApi.sendBroadcast({
        type: d.type,
        title: d.title,
        body: d.body,
        segment: d.segment,
        channels: d.channels?.length ? d.channels : ["in_app"],
        templateId: d.templateId || null,
      }),
    onSuccess: (b) => {
      toast(broadcastToast(b));
      qc.invalidateQueries({ queryKey: ["admin", "broadcasts"] });
      form.reset({ type: "promo", title: "", body: "", segment: "all", channels: ["in_app"], templateId: null });
    },
    onError: (e) => toast({ title: "Couldn't send", description: errorMessage(e), variant: "destructive" }),
  });

  const outageTemplates = (templates ?? []).filter((t) => t.eventKey === "outage" && t.active);
  const customTemplates = (templates ?? []).filter((t) => t.eventKey === "broadcast" && t.active);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">Broadcasts</h1>
        <p className="text-sm text-muted-foreground">Notify segments of your customer base in one click.</p>
      </header>

      <section className="grid gap-5 lg:grid-cols-5">
        {/* Composer */}
        <article className="rounded-2xl border border-border/60 bg-card p-5 lg:col-span-3">
          <h2 className="font-display text-lg font-bold">New broadcast</h2>
          <p className="mb-4 text-sm text-muted-foreground">In-app and optional SMS. SMS only queues when a sender ID is configured.</p>
          <form onSubmit={form.handleSubmit((d) => send.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Type</Label>
                <Select value={form.watch("type")} onValueChange={(v) => form.setValue("type", v as BroadcastInput["type"])}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="promo">Promotion</SelectItem>
                    <SelectItem value="outage">Outage notice</SelectItem>
                    <SelectItem value="expiry">Expiry reminder</SelectItem>
                    <SelectItem value="system">System update</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Audience</Label>
                <Select value={form.watch("segment")} onValueChange={(v) => form.setValue("segment", v as BroadcastInput["segment"])}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All customers</SelectItem>
                    <SelectItem value="active">Active only</SelectItem>
                    <SelectItem value="expiring">Expiring in 7 days</SelectItem>
                    <SelectItem value="suspended">Suspended</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Channels</Label>
                <Select
                  value={(form.watch("channels") ?? ["in_app"]).join("+")}
                  onValueChange={(v) =>
                    form.setValue("channels", v.split("+") as BroadcastInput["channels"])
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="in_app">In-app only</SelectItem>
                    <SelectItem value="in_app+sms">In-app + SMS</SelectItem>
                    <SelectItem value="sms">SMS only</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Use template (optional)</Label>
                <Select
                  value={form.watch("templateId") ?? "none"}
                  onValueChange={(v) => {
                    if (v === "none") {
                      form.setValue("templateId", null);
                      return;
                    }
                    form.setValue("templateId", v);
                    const tpl = (templates ?? []).find((t) => t.id === v);
                    if (tpl) form.setValue("body", tpl.body);
                  }}
                >
                  <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Custom message</SelectItem>
                    {customTemplates.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name || "Custom"} · {t.channel}
                      </SelectItem>
                    ))}
                    {outageTemplates.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        Outage · {t.channel}
                      </SelectItem>
                    ))}
                    {(templates ?? [])
                      .filter((t) => t.active && t.eventKey !== "outage" && t.eventKey !== "broadcast")
                      .slice(0, 8)
                      .map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.eventKey} · {t.channel}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Title</Label>
              <Input {...form.register("title")} placeholder="Scheduled maintenance tonight" />
              {form.formState.errors.title && <p className="text-xs text-destructive">{form.formState.errors.title.message}</p>}
            </div>

            <div className="space-y-1.5">
              <Label>Message</Label>
              <Textarea rows={4} {...form.register("body")} placeholder="Brief message your customers will read." />
              {form.formState.errors.body && <p className="text-xs text-destructive">{form.formState.errors.body.message}</p>}
            </div>

            {audience && (
              <div className="space-y-1 rounded-lg border border-border bg-surface-sunken px-3 py-2 text-xs text-muted-foreground" aria-live="polite">
                <p>
                  <span className="font-semibold text-foreground">Reaches {audience.recipients} customer{audience.recipients === 1 ? "" : "s"}.</span>
                  {audience.excludedNoConsent > 0 && ` ${audience.excludedNoConsent} left out: they haven't agreed to offers.`}
                </p>
                {typeWatch === "promo" && audience.recipients === 0 && audience.total > 0 && (
                  <p>Nobody here has agreed to offers yet. Customers opt in from their app, on the Wi-Fi page, or by telling your staff.</p>
                )}
                {wantsSms && audience.optOutFooter && <p>SMS end with “{audience.optOutFooter}”.</p>}
                {wantsSms &&
                  (audience.totalSegments !== null ? (
                    <p>
                      {audience.segmentsPerMessage} segment{audience.segmentsPerMessage === 1 ? "" : "s"} each, {audience.totalSegments} in total.{" "}
                      {audience.paidWithCredits
                        ? `Paid from SMS credits (${audience.balanceSegments ?? "—"} left); it won't send if there aren't enough.`
                        : "Sent through your own SMS gateway."}
                    </p>
                  ) : (
                    <p>Add a title and message to see the SMS cost.</p>
                  ))}
              </div>
            )}

            <Button type="submit"  size="lg" disabled={send.isPending} className="w-full md:w-auto">
              <Send className="mr-1 h-4 w-4" /> {send.isPending ? "Sending…" : "Send broadcast"}
            </Button>
          </form>
        </article>

        {/* History */}
        <article className="rounded-2xl border border-border/60 bg-card p-5 lg:col-span-2">
          <h2 className="mb-4 font-display text-lg font-bold">Recent broadcasts</h2>
          <div className="space-y-3">
            {isLoading ? (
              Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)
            ) : history?.length === 0 ? (
              <EmptyState
                icon={Megaphone}
                title="No broadcasts yet"
                description="Send an outage notice or promo to a customer segment."
              />
            ) : (
              history?.map((b) => {
                const meta = TYPE_META[b.type as keyof typeof TYPE_META] ?? TYPE_META.system;
                const Icon = meta.icon;
                return (
                  <div key={b.id} className="rounded-lg border border-border bg-background p-3">
                    <div className="flex items-start gap-3">
                      <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg", meta.color)}>
                        <Icon className="h-4 w-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{b.title}</p>
                        <p className="line-clamp-2 text-xs text-muted-foreground">{b.body}</p>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {b.recipientCount} recipients · {relativeTime(b.createdAt)}
                          {(b.channels ?? []).includes("sms") || (b.smsStatus && b.smsStatus !== "not_requested") ? (
                            <>
                              {" · "}
                              <span className={cn("font-medium", smsStatusClass(b.smsStatus ?? "not_requested"))}>
                                {SMS_STATUS_LABEL[b.smsStatus ?? "not_requested"]}
                              </span>
                            </>
                          ) : null}
                        </p>
                        {b.smsStatus === "failed" && b.smsError ? (
                          <p className="mt-1 text-[11px] text-destructive">{b.smsError}</p>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </article>
      </section>
    </div>
  );
}
