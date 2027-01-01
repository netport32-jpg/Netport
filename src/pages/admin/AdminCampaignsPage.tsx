import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Megaphone, MousePointerClick, TrendingUp, DollarSign, Plus, Pause, Play, Trash2, ChevronDown, BarChart3,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/admin/StatCard";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { opsApi, type CampaignDto, type CampaignSegment, type OfferAudience, type OfferType } from "@/lib/ops-api";
import { errorMessage } from "@/lib/api";
import { formatCurrency, relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

const schema = z
  .object({
    title: z.string().trim().min(3, "Min 3 chars").max(80),
    description: z.string().trim().min(10, "Min 10 chars").max(280),
    ctaLabel: z.string().trim().min(2).max(24),
    ctaHref: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((v) => (v.startsWith("/") && !v.startsWith("//")) || /^https:\/\/\S+$/i.test(v), "Use an in-app path (/app/…) or an https:// link"),
    startsAt: z.string().min(1, "Required"),
    endsAt: z.string().min(1, "Required"),
    audience: z.enum(["all", "segment"]),
    audienceSegment: z.enum(["active", "expiring", "suspended", "new"]).optional(),
    accentColor: z.string().min(1),
    enableOffer: z.boolean().default(false),
    offerAudience: z.enum(["active", "expiring_in_days", "expired", "inactive_days"]).optional(),
    offerAudienceDays: z.coerce.number().int().min(1).max(365).optional(),
    offerType: z.enum(["extra_days", "amount_off_fixed", "percent_off"]).optional(),
    offerValue: z.coerce.number().min(0).max(1_000_000).optional(),
    stackWithVoucher: z.boolean().optional(),
  })
  .refine((v) => v.audience !== "segment" || !!v.audienceSegment, { path: ["audienceSegment"], message: "Pick a segment" })
  .refine((v) => v.endsAt >= v.startsAt, { path: ["endsAt"], message: "Must be on or after the start date" })
  .refine((v) => !v.enableOffer || (!!v.offerAudience && !!v.offerType && v.offerValue !== undefined), {
    path: ["offerValue"],
    message: "Set offer audience, type, and value",
  });
type FormValues = z.infer<typeof schema>;

const STATUS_STYLES: Record<string, string> = {
  active: "bg-success/10 text-success ring-success/30",
  scheduled: "bg-info/10 text-info ring-info/30",
  paused: "bg-warning/15 text-warning ring-warning/40",
  ended: "bg-muted text-muted-foreground ring-border",
  draft: "bg-muted text-muted-foreground ring-border",
};

export default function AdminCampaignsPage() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const canManage = can("campaigns.manage");
  const [open, setOpen] = useState(false);
  const [analyticsId, setAnalyticsId] = useState<string | null>(null);

  const { data: kpis } = useQuery({ queryKey: ["campaigns", "kpis"], queryFn: () => opsApi.campaignKpis() });
  const { data: page, isLoading, isError, error } = useQuery({ queryKey: ["campaigns", "list"], queryFn: () => opsApi.listCampaigns() });
  const campaigns = page?.data;
  const invalidate = () => qc.invalidateQueries({ queryKey: ["campaigns"] });
  const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });

  const create = useMutation({
    mutationFn: (input: FormValues) =>
      opsApi.createCampaign({
        title: input.title,
        description: input.description,
        ctaLabel: input.ctaLabel,
        ctaHref: input.ctaHref,
        startsAt: new Date(`${input.startsAt}T00:00:00`).toISOString(),
        endsAt: new Date(`${input.endsAt}T23:59:59`).toISOString(),
        accentColor: input.accentColor,
        audience: input.audience,
        audienceSegment: input.audience === "segment" ? (input.audienceSegment as CampaignSegment) : null,
        channels: ["dashboard_card", "in_app"],
        offerRules: input.enableOffer
          ? {
              audience: input.offerAudience as OfferAudience,
              audienceDays: input.offerAudienceDays,
              offerType: input.offerType as OfferType,
              offerValue: input.offerValue ?? 0,
              stackWithVoucher: !!input.stackWithVoucher,
              requirePayBeforeDue: true,
            }
          : null,
      }),
    onSuccess: () => {
      toast({ title: "Campaign launched" });
      invalidate();
      setOpen(false);
    },
    onError: fail("Couldn't launch campaign"),
  });

  const togglePause = useMutation({
    mutationFn: ({ id, paused }: { id: string; paused: boolean }) => opsApi.pauseCampaign(id, paused),
    onSuccess: (c) => { toast({ title: c.isPaused ? "Campaign paused" : "Campaign resumed" }); invalidate(); },
    onError: fail("Couldn't update campaign"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => opsApi.deleteCampaign(id),
    onSuccess: () => { toast({ title: "Campaign deleted" }); invalidate(); },
    onError: fail("Couldn't delete campaign"),
  });

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">Marketing campaigns</h1>
          <p className="text-sm text-muted-foreground">Promote plans, track CTR, and measure revenue impact.</p>
        </div>
        {canManage && <CreateCampaignDialog open={open} onOpenChange={setOpen} onSubmit={(v) => create.mutate(v)} pending={create.isPending} />}
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Active" value={kpis?.active ?? 0} icon={Megaphone} accent="success" />
        <StatCard label="Total impressions" value={(kpis?.totalImpressions ?? 0).toLocaleString()} icon={TrendingUp} />
        <StatCard label="CTR" value={`${kpis?.ctr ?? 0}%`} icon={MousePointerClick} accent="info" />
        <StatCard label="Revenue from campaigns" value={formatCurrency(kpis?.totalRevenue ?? 0)} icon={DollarSign} accent="primary" />
      </div>

      <div className="grid gap-4">
        {isLoading ? (
          Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-32 rounded-2xl" />)
        ) : isError ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card p-10 text-center text-sm text-destructive">
            {errorMessage(error)}
          </div>
        ) : (campaigns ?? []).length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card p-10 text-center text-sm text-muted-foreground">
            No campaigns yet.{canManage && " Launch your first promo above."}
          </div>
        ) : (
          campaigns?.map((c) => {
            const accent = c.accentColor ?? "var(--primary)";
            const accentCss = accent.startsWith("#") ? accent : `hsl(${accent})`;
            const accentFade = accent.startsWith("#") ? `${accent}66` : `hsl(${accent} / 0.4)`;
            const stats = c.stats;
            return (
              <article key={c.id} className="overflow-hidden rounded-2xl border border-border/60 bg-card">
                <div
                  className="h-2 w-full"
                  style={{ background: `linear-gradient(90deg, ${accentCss}, ${accentFade})` }}
                />
                <div className="p-5">
                  <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-lg font-bold">{c.title}</h3>
                        <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ring-1", STATUS_STYLES[c.status])}>
                          {c.status}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">{c.description}</p>
                      <p className="mt-2 text-xs text-muted-foreground">
                        Audience: <strong>{c.audience}</strong>
                        {c.audienceSegment && <> · {c.audienceSegment}</>}
                        {c.offerRules && (
                          <>
                            {" · Offer: "}
                            <strong>
                              {c.offerRules.offerType === "extra_days"
                                ? `+${c.offerRules.offerValue} days`
                                : c.offerRules.offerType === "percent_off"
                                  ? `${c.offerRules.offerValue}% off`
                                  : `KES ${c.offerRules.offerValue.toLocaleString("en-KE")} off`}
                            </strong>
                            {` (${c.offerRules.audience})`}
                          </>
                        )}
                        {" · "}
                        {c.status === "scheduled" ? <>starts {relativeTime(c.startsAt)}</> : c.status === "ended" ? <>ended {relativeTime(c.endsAt)}</> : <>runs until {relativeTime(c.endsAt)}</>}
                      </p>
                    </div>
                    {canManage && (
                      <div className="flex shrink-0 gap-2">
                        {c.status !== "ended" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={togglePause.isPending}
                            onClick={() => togglePause.mutate({ id: c.id, paused: !c.isPaused })}
                          >
                            {c.isPaused ? <><Play className="h-3.5 w-3.5" /> Resume</> : <><Pause className="h-3.5 w-3.5" /> Pause</>}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={remove.isPending}
                          onClick={() => window.confirm(`Delete "${c.title}"?`) && remove.mutate(c.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
                    <Metric label="Impressions" value={(stats?.impressions ?? 0).toLocaleString()} />
                    <Metric label="Clicks" value={(stats?.clicks ?? 0).toLocaleString()} />
                    <Metric label="Conversions" value={(stats?.conversions ?? 0).toLocaleString()} />
                    <Metric label="CTR" value={`${stats?.ctr ?? 0}%`} />
                    <Metric label="Revenue" value={formatCurrency(stats?.revenue ?? 0)} />
                  </div>
                  <CampaignAnalyticsPanel
                    campaign={c}
                    open={analyticsId === c.id}
                    onOpenChange={(v) => setAnalyticsId(v ? c.id : null)}
                  />
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}

function CampaignAnalyticsPanel({
  campaign,
  open,
  onOpenChange,
}: {
  campaign: CampaignDto;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["campaigns", "analytics", campaign.id],
    queryFn: () => opsApi.campaignAnalytics(campaign.id),
    enabled: open,
  });

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="mt-4 border-t border-border/60 pt-3">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="gap-1.5 text-muted-foreground">
          <BarChart3 className="h-3.5 w-3.5" />
          {open ? "Hide" : "Show"} detailed analytics
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-3 space-y-3">
        {isLoading ? (
          <Skeleton className="h-24 w-full rounded-xl" />
        ) : isError ? (
          <p className="text-xs text-destructive">{errorMessage(error)}</p>
        ) : data ? (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Metric label="Unique reach" value={(data.uniqueReach ?? 0).toLocaleString()} />
              <Metric label="Dismissals" value={(data.dismissals ?? 0).toLocaleString()} />
              <Metric label="CTR" value={`${data.ctr ?? 0}%`} />
              <Metric label="CVR" value={`${data.cvr ?? 0}%`} />
            </div>
            {(data.daily?.length ?? 0) > 0 ? (
              <div className="overflow-hidden rounded-xl border border-border/60">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-muted/40 text-left text-muted-foreground">
                      <th className="px-3 py-2 font-medium">Day</th>
                      <th className="px-3 py-2 font-medium text-right">Imp.</th>
                      <th className="px-3 py-2 font-medium text-right">Clicks</th>
                      <th className="px-3 py-2 font-medium text-right">Conv.</th>
                      <th className="px-3 py-2 font-medium text-right">Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.daily.map((d) => (
                      <tr key={d.date} className="border-t border-border/40">
                        <td className="px-3 py-1.5 num">{d.date}</td>
                        <td className="px-3 py-1.5 text-right num">{d.impressions}</td>
                        <td className="px-3 py-1.5 text-right num">{d.clicks}</td>
                        <td className="px-3 py-1.5 text-right num">{d.conversions}</td>
                        <td className="px-3 py-1.5 text-right num">{formatCurrency(d.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">No daily events in the last 30 days yet.</p>
            )}
          </>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-muted/40 p-3">
      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-display text-base font-bold num">{value}</p>
    </div>
  );
}

function CreateCampaignDialog({
  open, onOpenChange, onSubmit, pending,
}: { open: boolean; onOpenChange: (v: boolean) => void; onSubmit: (v: FormValues) => void; pending: boolean }) {
  const today = new Date().toISOString().slice(0, 10);
  const in14 = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const form = useForm<z.input<typeof schema>, unknown, FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      title: "",
      description: "",
      ctaLabel: "Renew now",
      ctaHref: "/app/subscription",
      startsAt: today,
      endsAt: in14,
      audience: "all",
      accentColor: "162 75% 43%",
      enableOffer: false,
      offerAudience: "expiring_in_days",
      offerAudienceDays: 3,
      offerType: "extra_days",
      offerValue: 5,
      stackWithVoucher: false,
    },
  });
  const audience = form.watch("audience");
  const enableOffer = form.watch("enableOffer");
  const offerAudience = form.watch("offerAudience");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button ><Plus className="h-4 w-4" /> New campaign</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Launch a campaign</DialogTitle>
          <DialogDescription>Banners, conditional offers, and conversion tracking.</DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="title">Title</Label>
            <Input id="title" {...form.register("title")} placeholder="Evening Boost — 50% off Pro" />
            {form.formState.errors.title && <p className="text-xs text-destructive">{form.formState.errors.title.message}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="description">Description</Label>
            <Textarea id="description" rows={3} {...form.register("description")} />
            {form.formState.errors.description && <p className="text-xs text-destructive">{form.formState.errors.description.message}</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ctaLabel">CTA label</Label>
              <Input id="ctaLabel" {...form.register("ctaLabel")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ctaHref">CTA link</Label>
              <Input id="ctaHref" {...form.register("ctaHref")} />
              {form.formState.errors.ctaHref && <p className="text-xs text-destructive">{form.formState.errors.ctaHref.message}</p>}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="startsAt">Starts</Label>
              <Input id="startsAt" type="date" {...form.register("startsAt")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="endsAt">Ends</Label>
              <Input id="endsAt" type="date" {...form.register("endsAt")} />
              {form.formState.errors.endsAt && <p className="text-xs text-destructive">{form.formState.errors.endsAt.message}</p>}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Audience</Label>
              <Select value={audience} onValueChange={(v) => form.setValue("audience", v as "all" | "segment")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All customers</SelectItem>
                  <SelectItem value="segment">Segment</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {audience === "segment" && (
              <div className="space-y-1.5">
                <Label>Segment</Label>
                <Select onValueChange={(v) => form.setValue("audienceSegment", v as CampaignSegment)}>
                  <SelectTrigger><SelectValue placeholder="Pick" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="expiring">Expiring soon</SelectItem>
                    <SelectItem value="suspended">Suspended</SelectItem>
                    <SelectItem value="new">New customers</SelectItem>
                  </SelectContent>
                </Select>
                {form.formState.errors.audienceSegment && <p className="text-xs text-destructive">{form.formState.errors.audienceSegment.message}</p>}
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Accent colour (HSL)</Label>
            <Select value={form.watch("accentColor")} onValueChange={(v) => form.setValue("accentColor", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="162 75% 43%">Brand green</SelectItem>
                <SelectItem value="210 85% 55%">Ocean blue</SelectItem>
                <SelectItem value="30 95% 55%">Sunset orange</SelectItem>
                <SelectItem value="280 65% 60%">Royal purple</SelectItem>
                <SelectItem value="0 80% 60%">Bold red</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="rounded-lg border border-border bg-surface-sunken p-3 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold">Conditional offer</p>
                <p className="text-xs text-muted-foreground">e.g. pay before due → +5 days or KES 400 off. Customers who agreed to offers are told once, and get at most one offer a day.</p>
              </div>
              <Switch checked={enableOffer} onCheckedChange={(v) => form.setValue("enableOffer", v, { shouldDirty: true })} />
            </div>
            {enableOffer && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Who qualifies</Label>
                  <Select
                    value={offerAudience}
                    onValueChange={(v) => form.setValue("offerAudience", v as OfferAudience)}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="expiring_in_days">Expiring in N days</SelectItem>
                      <SelectItem value="expired">Expired / suspended</SelectItem>
                      <SelectItem value="inactive_days">Inactive N days</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {(offerAudience === "expiring_in_days" || offerAudience === "inactive_days") && (
                  <div className="space-y-1.5">
                    <Label>Days</Label>
                    <Input type="number" min={1} max={365} {...form.register("offerAudienceDays")} />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label>Offer type</Label>
                  <Select
                    value={form.watch("offerType")}
                    onValueChange={(v) => form.setValue("offerType", v as OfferType)}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="extra_days">Extra days</SelectItem>
                      <SelectItem value="amount_off_fixed">KES off</SelectItem>
                      <SelectItem value="percent_off">Percent off</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Value</Label>
                  <Input type="number" min={0} {...form.register("offerValue")} />
                  {form.formState.errors.offerValue && (
                    <p className="text-xs text-destructive">{form.formState.errors.offerValue.message}</p>
                  )}
                </div>
                <div className="sm:col-span-2 flex items-center justify-between rounded-md border border-border bg-card px-3 py-2">
                  <span className="text-xs text-muted-foreground">Stack with vouchers (money offers)</span>
                  <Switch
                    checked={!!form.watch("stackWithVoucher")}
                    onCheckedChange={(v) => form.setValue("stackWithVoucher", v)}
                  />
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit"  disabled={pending}>{pending ? "Launching…" : "Launch"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
