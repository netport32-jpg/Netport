import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { SettingsTabs, SETTINGS_TABS, type SettingsTab } from "@/components/admin/settings/SettingsTabs";
import { BrandFontsSection } from "@/components/admin/settings/BrandFontsSection";
import { LegalSection } from "@/components/admin/settings/LegalSection";
import { SectionHeader } from "@/components/admin/settings/SectionHeader";
import { NewRequestsSection } from "@/components/admin/settings/NewRequestsSection";
import { ServicePoliciesSection } from "@/components/admin/settings/ServicePoliciesSection";
import { WebsiteInstallSection } from "@/components/admin/settings/WebsiteInstallSection";
import { StatusPageSection } from "@/components/admin/settings/StatusPageSection";
import { AndroidAppSection } from "@/components/admin/settings/AndroidAppSection";
import { CustomFieldsSection } from "@/components/admin/settings/CustomFieldsSection";
import { SmsGatewaysSection } from "@/components/admin/settings/SmsGatewaysSection";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Save,
  CreditCard,
  Palette,
  ToggleRight,
  Image as ImageIcon,
  Megaphone,
  Plus,
  Trash2,
  Landmark,
  Phone,
  AlertTriangle,
  Globe,
  CheckCircle2,
  Copy,
  Bell,
  ChevronDown,
  Upload,
  Smartphone,
  Code2,
  MessageSquare,
  Monitor,
  KeyRound,
} from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  adminApi,
  type BankAccountInput,
  type CollectionAccount,
  type CollectionAccountInput,
  type CustomDomain,
  type TenantConfig,
  type TenantConfigPatch,
} from "@/lib/admin-api";
import { API_BASE, errorMessage } from "@/lib/api";
import {
  tenantBrandingSchema,
  type TenantBrandingInput,
} from "@/lib/validators";
import { applyBranding } from "@/lib/branding";
import { ThemePreferenceControl } from "@/components/theme/ThemeToggle";
import { toast } from "@/hooks/use-toast";
import { useAuth } from "@/stores/auth";
import { OnlineGatewaysSection, OtherWaysToPaySection } from "@/components/settings/PaymentMethodsSections";

/** A logo linked from another site before links were dropped: it still shows, until a file replaces it. */
const isUploadedLogo = (url: string | null | undefined) => !!url && url.includes("/public/uploads/");
const LOGO_MAX_BYTES = 2 * 1024 * 1024;

export default function AdminSettingsPage() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "settings"],
    queryFn: adminApi.getSettings,
  });
  const { data: collections } = useQuery({
    queryKey: ["admin", "collection-accounts"],
    queryFn: adminApi.listCollectionAccounts,
  });
  const { data: banks } = useQuery({
    queryKey: ["admin", "bank-accounts"],
    queryFn: adminApi.listBankAccounts,
  });
  const [pending, setPending] = useState<TenantBrandingInput | null>(null);

  const form = useForm<z.input<typeof tenantBrandingSchema>, unknown, TenantBrandingInput>({
    resolver: zodResolver(tenantBrandingSchema),
    defaultValues: {
      ispName: "",
      appName: "",
      supportPhone: "",
      supportEmail: "",
      whatsappNumber: "",
      primaryColor: "#1747C9",
      supportBanner: "",
      logoUrl: "",
      landingHeadline: "",
      landingCtaLabel: "",
      landingCtaUrl: "",
      enableRouterSelfService: true,
      enableReferrals: true,
      enableCampaigns: true,
      enablePause: false,
      pauseMaxDays: 30,
      pausesPerYear: 2,
      enableReboot: false,
      speedTestUrl: "",
    },
  });

  useEffect(() => {
    if (!data) return;
    form.reset({
      ispName: data.ispName,
      appName: data.appName ?? data.ispName,
      supportPhone: data.supportPhone,
      supportEmail: data.supportEmail,
      whatsappNumber: data.whatsappNumber ?? "",
      primaryColor: data.primaryColor,
      supportBanner: data.supportBanner ?? "",
      logoUrl: data.logoUrl ?? "",
      landingHeadline: data.landingHeadline ?? "",
      landingCtaLabel: data.landingCtaLabel ?? "",
      landingCtaUrl: data.landingCtaUrl ?? "",
      enableRouterSelfService: data.featureFlags?.routerSelfService ?? true,
      enableReferrals: data.featureFlags?.referrals ?? true,
      enableCampaigns: data.featureFlags?.campaigns ?? true,
      enablePause: data.featureFlags?.selfServicePause ?? false,
      pauseMaxDays: data.featureFlags?.pauseMaxDays ?? 30,
      pausesPerYear: data.featureFlags?.pausesPerYear ?? 2,
      enableReboot: data.featureFlags?.selfServiceReboot ?? false,
      speedTestUrl: data.featureFlags?.speedTestUrl ?? "",
    });
  }, [data, form]);

  const save = useMutation({
    mutationFn: (d: TenantBrandingInput) => {
      const patch: TenantConfigPatch = {
        ispName: d.ispName,
        appName: d.appName,
        supportPhone: d.supportPhone,
        supportEmail: d.supportEmail,
        whatsappNumber: d.whatsappNumber || "",
        primaryColor: d.primaryColor.startsWith("#")
          ? d.primaryColor
          : `#${d.primaryColor}`,
        supportBanner: d.supportBanner || "",
        logoUrl: d.logoUrl || "",
        landingHeadline: d.landingHeadline || "",
        landingCtaLabel: d.landingCtaLabel || "",
        landingCtaUrl: d.landingCtaUrl || "",
        featureFlags: {
          routerSelfService: !!d.enableRouterSelfService,
          referrals: !!d.enableReferrals,
          campaigns: !!d.enableCampaigns,
          selfServicePause: !!d.enablePause,
          pauseMaxDays: Number(d.pauseMaxDays) || 30,
          pausesPerYear: Number(d.pausesPerYear) || 2,
          selfServiceReboot: !!d.enableReboot,
          speedTestUrl: d.speedTestUrl ? d.speedTestUrl : null,
        },
      };
      return adminApi.updateSettings(patch);
    },
    onSuccess: (next) => {
      toast({
        title: "Settings saved",
        description: "Branding is live across the subscriber portal.",
      });
      applyBranding({
        primaryColor: next.primaryColor,
        appName: next.appName,
        logoUrl: next.logoUrl,
      });
      qc.invalidateQueries({ queryKey: ["admin", "settings"] });
      setPending(null);
    },
    onError: (e) =>
      toast({
        title: "Couldn't save",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  const toggleProvider = useMutation({
    mutationFn: (patch: TenantConfigPatch) => adminApi.updateSettings(patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "settings"] }),
    onError: (e) =>
      toast({
        title: "Couldn't update provider",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  const tenantSlug = useAuth((s) => s.session?.tenant?.slug);
  const [params, setParams] = useSearchParams();
  const tab: SettingsTab = SETTINGS_TABS.some((t) => t.id === params.get("tab")) ? (params.get("tab") as SettingsTab) : "brand";
  const setTab = (t: SettingsTab) => setParams((p) => { p.set("tab", t); return p; }, { replace: true });

  const uploadLogo = useMutation({
    mutationFn: (file: File) => adminApi.uploadLogo(file),
    onSuccess: (next) => {
      toast({ title: "Logo uploaded" });
      form.setValue("logoUrl", next.logoUrl ?? "", { shouldDirty: false });
      applyBranding({
        primaryColor: next.primaryColor,
        appName: next.appName,
        logoUrl: next.logoUrl,
      });
      qc.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (e) =>
      toast({
        title: "Upload failed",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  if (isLoading || !data)
    return <Skeleton className="h-96 w-full rounded-xl" />;

  const previewColor = form.watch("primaryColor");
  const previewLogo = form.watch("logoUrl");
  const hasPaybill = (collections ?? []).some(
    (c) => c.type === "paybill" && c.isActive,
  );

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Business settings</h1>
        <p className="text-sm text-muted-foreground">
          How your business looks to customers, how they pay you, what your app does, and which messages go out.
        </p>
      </header>

      <SettingsTabs value={tab} onChange={setTab} />

      <div role="tabpanel" id={`settings-panel-${tab}`} aria-labelledby={`settings-tab-${tab}`} className="space-y-6">
      <form
        onSubmit={form.handleSubmit((d) => setPending(d))}
        className="space-y-6"
      >
        {tab === "brand" && (<>
        <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
          <SectionHeader
            icon={Palette}
            title="Brand identity"
            subtitle="How subscribers see your portal"
          />
          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label="ISP / company name"
              error={form.formState.errors.ispName?.message}
            >
              <Input {...form.register("ispName")} />
            </Field>
            <Field
              label="App name"
              error={form.formState.errors.appName?.message}
            >
              <Input {...form.register("appName")} />
            </Field>
            <Field label="Primary brand colour">
              <div className="flex gap-2">
                <Input
                  type="color"
                  {...form.register("primaryColor")}
                  className="h-10 w-16 cursor-pointer p-1"
                />
                <Input
                  {...form.register("primaryColor")}
                  placeholder="#1747C9"
                />
              </div>
            </Field>
            <Field label="Logo">
              <div className="flex flex-col gap-2">
                {previewLogo && (
                  <div className="flex items-center gap-3 rounded-lg border border-border bg-surface-sunken p-2">
                    <img src={previewLogo} alt="Your logo" className="h-10 w-10 rounded object-contain" />
                    <span className="min-w-0 flex-1 text-sm text-muted-foreground">
                      {isUploadedLogo(previewLogo) ? "Uploaded logo" : "Linked from another site. Upload the file instead"}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => form.setValue("logoUrl", "", { shouldDirty: true })}
                    >
                      Remove
                    </Button>
                  </div>
                )}
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border bg-surface-sunken px-3 py-2 text-sm hover:border-primary/50">
                  <Upload className="h-4 w-4 text-primary" />
                  {uploadLogo.isPending ? "Uploading…" : previewLogo ? "Replace logo file" : "Upload logo file"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    disabled={uploadLogo.isPending}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f && f.size > LOGO_MAX_BYTES) {
                        toast({ title: "Logo too large", description: `This file is ${(f.size / 1024 / 1024).toFixed(1)} MB. Use one up to 2 MB.`, variant: "destructive" });
                      } else if (f) uploadLogo.mutate(f);
                      e.target.value = "";
                    }}
                  />
                </label>
                <p className="text-xs text-muted-foreground">
                  PNG, JPEG or WebP, up to 2 MB, and 128 to 4,000 pixels. We resize it for you.
                </p>
              </div>
            </Field>
            <div className="md:col-span-2">
              <Field label="Support banner copy">
                <Textarea
                  {...form.register("supportBanner")}
                  rows={2}
                  placeholder="Fast support for your home internet."
                />
              </Field>
            </div>
            <div className="md:col-span-2 rounded-lg border border-dashed border-border p-4 space-y-3">
              <p className="text-sm font-semibold">
                Branded landing (plain text only)
              </p>
              <p className="text-xs text-muted-foreground">
                Headline and CTA shown on your portal host and embed banner. Raw
                HTML/JS uploads are not allowed (XSS risk).
              </p>
              <div className="grid gap-3 md:grid-cols-2">
                <Field
                  label="Landing headline"
                  error={form.formState.errors.landingHeadline?.message}
                >
                  <Input
                    {...form.register("landingHeadline")}
                    placeholder="Pay and renew in one place"
                    maxLength={120}
                  />
                </Field>
                <Field
                  label="CTA label"
                  error={form.formState.errors.landingCtaLabel?.message}
                >
                  <Input
                    {...form.register("landingCtaLabel")}
                    placeholder="Sign in"
                    maxLength={40}
                  />
                </Field>
                <div className="md:col-span-2">
                  <Field
                    label="CTA URL (https or /path)"
                    error={form.formState.errors.landingCtaUrl?.message}
                  >
                    <Input
                      {...form.register("landingCtaUrl")}
                      placeholder="/auth/login"
                      className="font-mono text-sm"
                    />
                  </Field>
                </div>
              </div>
            </div>
          </div>
          <div className="mt-5 rounded-lg border border-border bg-surface-sunken p-4">
            <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Preview
            </p>
            <div
              className="flex items-center gap-3 rounded-lg p-4 text-white"
              style={{
                background: `linear-gradient(135deg, ${previewColor}, ${previewColor}dd)`,
              }}
            >
              {previewLogo ? (
                <img
                  src={previewLogo}
                  alt=""
                  className="h-9 w-9 rounded-lg bg-white/15 p-1"
                />
              ) : (
                <div className="grid h-9 w-9 place-items-center rounded-lg bg-white/15">
                  <ImageIcon className="h-4 w-4" />
                </div>
              )}
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold">
                  {form.watch("appName") || "Your app"}
                </p>
                <p className="truncate text-xs text-white/80">
                  {form.watch("supportBanner") || "Tagline"}
                </p>
              </div>
            </div>
          </div>
        </article>

        <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
          <SectionHeader
            icon={Phone}
            title="Support contacts"
            subtitle="Shown in the subscriber portal"
          />
          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label="Support phone"
              error={form.formState.errors.supportPhone?.message}
            >
              <Input
                {...form.register("supportPhone")}
                type="tel"
                placeholder="0712 345 678"
              />
            </Field>
            <Field
              label="Support email"
              error={form.formState.errors.supportEmail?.message}
            >
              <Input type="email" {...form.register("supportEmail")} />
            </Field>
            <div className="md:col-span-2">
              <Field label="WhatsApp number (optional)">
                <Input
                  {...form.register("whatsappNumber")}
                  placeholder="+254712345678"
                />
              </Field>
            </div>
          </div>
        </article>

        </>)}

        {tab === "app" && (
        <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
          <SectionHeader
            icon={ToggleRight}
            title="What customers can do in the app"
            subtitle="Turn parts of your customer app on or off"
          />
          <div className="space-y-3">
            <FlagRow
              label="Change their Wi-Fi password"
              hint="Customers change their home Wi-Fi name and password themselves (supported routers only)."
              checked={form.watch("enableRouterSelfService")}
              onChange={(v) =>
                form.setValue("enableRouterSelfService", v, {
                  shouldDirty: true,
                })
              }
            />
            <FlagRow
              label="Refer a friend"
              hint="Customers invite friends and earn the reward you set under Marketing → Referrals."
              checked={form.watch("enableReferrals")}
              onChange={(v) =>
                form.setValue("enableReferrals", v, { shouldDirty: true })
              }
            />
            <FlagRow
              label="Offers in the app"
              hint="Show your running campaigns as banners on the customer app's home screen."
              checked={form.watch("enableCampaigns")}
              onChange={(v) =>
                form.setValue("enableCampaigns", v, { shouldDirty: true })
              }
            />
            <FlagRow
              label="Pause their plan"
              hint="For holidays or travel: internet stops, the days left are kept and added back when they resume or the pause ends. Staff can always pause from the customer page."
              checked={form.watch("enablePause")}
              onChange={(v) => form.setValue("enablePause", v, { shouldDirty: true })}
            />
            {form.watch("enablePause") && (
              <div className="ml-4 grid gap-3 border-l border-border pl-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="pause-max">Longest pause (days)</Label>
                  <Input id="pause-max" type="number" min={1} max={90} {...form.register("pauseMaxDays")} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="pause-year">Pauses allowed a year</Label>
                  <Input id="pause-year" type="number" min={1} max={12} {...form.register("pausesPerYear")} />
                </div>
              </div>
            )}
            <FlagRow
              label="Restart their router"
              hint="A button in the app restarts the customer's router (managed routers only, up to 3 times an hour). Needs Wi-Fi self-service on."
              checked={form.watch("enableReboot")}
              onChange={(v) => form.setValue("enableReboot", v, { shouldDirty: true })}
            />
            <div className="grid gap-1.5 rounded-lg border border-border p-3">
              <Label htmlFor="speed-url">Speed test link (optional)</Label>
              <Input id="speed-url" placeholder="https://fast.com" {...form.register("speedTestUrl")} />
              <p className="text-xs text-muted-foreground">Shows a "Test my speed" button in the app. Use your own speed test server or a public one. Leave empty to hide it.</p>
              {form.formState.errors.speedTestUrl && <p className="text-xs text-danger">{form.formState.errors.speedTestUrl.message}</p>}
            </div>
          </div>
        </article>

        )}

        {(tab === "brand" || tab === "app") && (
        <div className="sticky bottom-0 z-10 -mx-4 border-t border-border bg-background/95 px-4 py-3 backdrop-blur md:mx-0 md:rounded-xl md:border md:px-5">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              Changes reach every customer's app as soon as you save.
            </p>
            <Button
              type="submit"
              disabled={save.isPending || !form.formState.isDirty}
            >
              <Save className="mr-1 h-4 w-4" />
              {save.isPending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
        )}
      </form>

      {tab === "brand" && (<>
      <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
        <SectionHeader
          icon={Monitor}
          title="Console appearance"
          subtitle="Light, dark, or match your device"
        />
        <ThemePreferenceControl />
      </article>
      <BrandFontsSection heading={data.fontHeading} body={data.fontBody} />

      </>)}

      {tab === "app" && (<>
      <AuthenticationSection config={data} />
      <WebsiteInstallSection slug={tenantSlug} ispName={form.watch("ispName") || "our"} />
      <AndroidAppSection />
      <DomainsSection
        tlsAutomationConfigured={!!data?.tlsAutomationConfigured}
      />
      <StatusPageSection slug={tenantSlug} />
      <LegalSection slug={tenantSlug} />
      </>)}

      {tab === "messages" && (<>
      <NotificationsSection config={data} />
      <MessagingCreditsSection />
      <SmsGatewaysSection platformFallback={data?.sms?.platformFallback ?? true} />
      </>)}

      {tab === "rules" && (<>
      <NewRequestsSection />
      <ServicePoliciesSection />
      <CustomFieldsSection />
      </>)}

      {tab === "payments" && (<>
      {!hasPaybill && (
        <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Recommend Paybill over Till</p>
            <p className="text-warning/90">
              Paybill C2B includes the subscriber account as Bill Ref and
              auto-allocates. Till C2B has no account reference — every payment
              needs staff approval in the suspense queue.
            </p>
          </div>
        </div>
      )}

      <CollectionAccountsSection accounts={collections ?? []} />

      <OnlineGatewaysSection />

      <OtherWaysToPaySection />

      <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
        <SectionHeader
          icon={CreditCard}
          title="Ways customers can pay"
          subtitle="Switch a whole payment method on or off for every customer"
        />
        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-lg border border-border bg-surface-sunken p-4">
            <div>
              <p className="font-semibold">M-Pesa</p>
              <p className="text-xs text-muted-foreground">
                {data.providers.mpesa.enabled
                  ? `Enabled · ${data.providers.mpesa.shortcode || "no shortcode"} · ${data.providers.mpesa.collectionMode}`
                  : "Disabled"}
              </p>
            </div>
            <Switch
              checked={data.providers.mpesa.enabled}
              onCheckedChange={(v) =>
                toggleProvider.mutate({ providers: { mpesa: { enabled: v } } })
              }
            />
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border bg-surface-sunken p-4">
            <div>
              <p className="font-semibold">Bank transfer</p>
              <p className="text-xs text-muted-foreground">
                {data.providers.bank.enabled
                  ? "On: your bank details show on the pay screen; staff confirm each transfer"
                  : "Disabled"}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                For cards, add a Paystack account under M-Pesa and card accounts above. NetPort never sees card
                numbers or bank logins.
              </p>
            </div>
            <Switch
              checked={data.providers.bank.enabled}
              onCheckedChange={(v) =>
                toggleProvider.mutate({ providers: { bank: { enabled: v } } })
              }
            />
          </div>
        </div>
      </article>

      <BankAccountsSection accounts={banks ?? []} />
      </>)}
      </div>

      <AlertDialog
        open={!!pending}
        onOpenChange={(o) => !o && setPending(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Publish branding changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Updates roll out to every subscriber using your portal
              immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => pending && save.mutate(pending)}>
              <Megaphone className="mr-1 h-4 w-4" /> Publish
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function MessagingCreditsSection() {
  const qc = useQueryClient();
  const { data: bal } = useQuery({
    queryKey: ["admin", "messaging-credits"],
    queryFn: adminApi.getMessagingCredits,
  });
  const { data: logs } = useQuery({
    queryKey: ["admin", "delivery-logs"],
    queryFn: () => adminApi.listDeliveryLogs({ limit: 15 }),
  });
  const { data: ledger } = useQuery({
    queryKey: ["admin", "messaging-ledger"],
    queryFn: () => adminApi.listMessagingLedger({ limit: 10 }),
  });
  const [segmentsReq, setSegmentsReq] = useState("500");
  const [note, setNote] = useState("");

  const recharge = useMutation({
    mutationFn: () =>
      adminApi.requestSmsRecharge({
        segmentsRequested: Number(segmentsReq) || undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: (r) => {
      toast({ title: "Recharge requested", description: r.message });
      qc.invalidateQueries({ queryKey: ["admin", "messaging-credits"] });
    },
    onError: (e) =>
      toast({
        title: "Request failed",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <SectionHeader
        icon={MessageSquare}
        title="Messaging credits"
        subtitle="Prepaid SMS segments (platform Africa’s Talking). Debited before each billable send."
      />
      {bal?.lowBalance && (
        <div className="mb-4 flex items-start gap-3 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Low SMS balance:{" "}
            <span className="font-semibold">{bal.balanceSegments}</span>{" "}
            segments (threshold {bal.lowThreshold}). Recharge before broadcasts
            or OTP.
          </p>
        </div>
      )}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-border bg-surface-sunken p-3">
          <p className="text-xs text-muted-foreground">Balance</p>
          <p className="text-2xl font-semibold tabular-nums">
            {bal?.balanceSegments ?? "—"}
          </p>
          <p className="text-[11px] text-muted-foreground">segments</p>
        </div>
        <div className="rounded-lg border border-border bg-surface-sunken p-3">
          <p className="text-xs text-muted-foreground">Price</p>
          <p className="text-2xl font-semibold tabular-nums">
            KES {bal?.priceKesPerSegment?.toFixed(2) ?? "—"}
          </p>
          <p className="text-[11px] text-muted-foreground">per segment</p>
        </div>
        <div className="rounded-lg border border-border bg-surface-sunken p-3">
          <p className="text-xs text-muted-foreground">Low alert at</p>
          <p className="text-2xl font-semibold tabular-nums">
            {bal?.lowThreshold ?? "—"}
          </p>
          <p className="text-[11px] text-muted-foreground">segments</p>
        </div>
      </div>
      <div className="mb-6 flex flex-wrap items-end gap-3">
        <Field label="Segments to request">
          <Input
            type="number"
            min={1}
            value={segmentsReq}
            onChange={(e) => setSegmentsReq(e.target.value)}
            className="w-36"
          />
        </Field>
        <Field label="Note (optional)">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="M-Pesa ref…"
            className="w-48"
          />
        </Field>
        <Button
          type="button"
          onClick={() => recharge.mutate()}
          disabled={recharge.isPending}
        >
          {recharge.isPending ? "Sending…" : "Request recharge"}
        </Button>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-semibold">Recent ledger</h3>
          <div className="max-h-56 space-y-1 overflow-y-auto text-xs">
            {(ledger?.data ?? []).length === 0 && (
              <p className="text-muted-foreground">No ledger entries yet.</p>
            )}
            {(ledger?.data ?? []).map((e) => (
              <div
                key={e.id}
                className="flex justify-between gap-2 rounded border border-border/60 px-2 py-1.5"
              >
                <span
                  className={
                    e.direction === "credit"
                      ? "text-success"
                      : "text-destructive"
                  }
                >
                  {e.direction === "credit" ? "+" : "−"}
                  {e.segments} · {e.reason}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  bal {e.balanceAfter}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold">Delivery log</h3>
          <div className="max-h-56 space-y-1 overflow-y-auto text-xs">
            {(logs?.data ?? []).length === 0 && (
              <p className="text-muted-foreground">No delivery attempts yet.</p>
            )}
            {(logs?.data ?? []).map((l) => (
              <div
                key={l.id}
                className="rounded border border-border/60 px-2 py-1.5"
              >
                <div className="flex justify-between gap-2">
                  <span className="font-medium">
                    {l.channel} · {l.messageClass}
                  </span>
                  <span
                    className={
                      l.status === "sent"
                        ? "text-success"
                        : l.status === "failed" || l.status === "skipped_unpaid" || l.status === "skipped_address"
                          ? "text-destructive"
                          : "text-muted-foreground"
                    }
                  >
                    {l.status === "skipped_address" ? "not sent" : l.status}
                  </span>
                </div>
                <p className="text-muted-foreground">
                  {l.toMasked}
                  {l.segments ? ` · ${l.segments} seg` : ""}
                  {l.error ? ` · ${l.error}` : ""}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </article>
  );
}

function AuthenticationSection({ config }: { config: TenantConfig }) {
  const qc = useQueryClient();
  const auth = config.auth ?? {
    passwordLogin: true,
    otpLogin: false,
    identifiers: { phone: true, email: true, accountNumber: true },
    allowSmsPasswordReset: true,
  };

  const save = useMutation({
    mutationFn: (patch: TenantConfigPatch) => adminApi.updateSettings(patch),
    onSuccess: () => {
      toast({ title: "Authentication settings saved" });
      qc.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (err) =>
      toast({
        title: "Couldn't save",
        description: errorMessage(err),
        variant: "destructive",
      }),
  });

  const patchAuth = (partial: NonNullable<TenantConfigPatch["auth"]>) =>
    save.mutate({
      auth: {
        passwordLogin: partial.passwordLogin ?? auth.passwordLogin,
        otpLogin: partial.otpLogin ?? auth.otpLogin,
        allowSmsPasswordReset:
          partial.allowSmsPasswordReset ?? auth.allowSmsPasswordReset,
        identifiers: { ...auth.identifiers, ...(partial.identifiers ?? {}) },
        ...(partial.staffMfa ? { staffMfa: partial.staffMfa } : {}),
      },
    });

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <SectionHeader
        icon={KeyRound}
        title="Authentication"
        subtitle="How subscribers sign in to your portal"
      />
      <div className="space-y-3">
        <FlagRow
          label="Password login"
          hint="Subscribers sign in with phone/email/account + password (recommended)."
          checked={auth.passwordLogin}
          onChange={(v) => patchAuth({ passwordLogin: v })}
        />
        <FlagRow
          label="One-time code (OTP)"
          hint="Optional SMS/email codes. Off by default to avoid surprise messaging costs."
          checked={auth.otpLogin}
          onChange={(v) => patchAuth({ otpLogin: v })}
        />
        <FlagRow
          label="Allow SMS password reset"
          hint="When a subscriber has no email, send the reset/set-password link by SMS."
          checked={auth.allowSmsPasswordReset}
          onChange={(v) => patchAuth({ allowSmsPasswordReset: v })}
        />
      </div>
      <div className="mt-5 space-y-3 border-t border-border pt-5">
        <p className="text-sm font-medium">Login identifiers</p>
        <p className="text-xs text-muted-foreground">
          Choose which fields subscribers may use to look up their account.
        </p>
        <FlagRow
          label="Phone"
          hint="Primary for Kenya — required on every customer row."
          checked={auth.identifiers.phone}
          onChange={(v) => patchAuth({ identifiers: { phone: v } })}
        />
        <FlagRow
          label="Email"
          hint="Preferred for password-reset magic links."
          checked={auth.identifiers.email}
          onChange={(v) => patchAuth({ identifiers: { email: v } })}
        />
        <FlagRow
          label="Account number"
          hint="Lookup only — messaging still goes to phone/email on file."
          checked={auth.identifiers.accountNumber}
          onChange={(v) => patchAuth({ identifiers: { accountNumber: v } })}
        />
      </div>
      <div className="mt-5 space-y-3 border-t border-border pt-5">
        <p className="text-sm font-medium">Staff sign-in</p>
        <p className="text-xs text-muted-foreground">
          Anyone who can move money, change settings or manage staff always needs two-step sign-in. Changing this asks you to confirm it's you.
        </p>
        <FlagRow
          label="Require two-step sign-in for all staff"
          hint="New requirements give each person 7 days to set it up."
          checked={auth.staffMfa === "all"}
          onChange={(v) => patchAuth({ staffMfa: v ? "all" : "privileged" })}
        />
      </div>
      {save.isPending && (
        <p className="mt-3 text-xs text-muted-foreground">Saving…</p>
      )}
    </article>
  );
}

function NotificationsSection({ config }: { config: TenantConfig }) {
  const qc = useQueryClient();
  const prefs = config.notificationPrefs ?? {
    enableSmsRenewals: false,
    enableInApp: true,
    channelOrder: ["in_app", "sms"] as ("in_app" | "sms")[],
  };
  const [senderId, setSenderId] = useState(config.sms?.senderId ?? "");

  useEffect(() => {
    setSenderId(config.sms?.senderId ?? "");
  }, [config.sms?.senderId]);

  const save = useMutation({
    mutationFn: (patch: TenantConfigPatch) => adminApi.updateSettings(patch),
    onSuccess: () => {
      toast({ title: "Notification settings saved" });
      qc.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (e) =>
      toast({
        title: "Couldn't save",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <SectionHeader
        icon={Bell}
        title="Notifications"
        subtitle="What customers are told automatically, and how"
      />
      <div className="space-y-3">
        <p className="rounded-lg border border-border bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">
          SMS goes through NetPort and is paid from your SMS credits, one per
          segment (about 160 characters), unless you add your own gateway
          below. Top up under Billing → SMS credits.
        </p>
        <FlagRow
          label="SMS renewal reminders"
          hint="Three days and one day before a package ends."
          checked={prefs.enableSmsRenewals}
          onChange={(v) =>
            save.mutate({ notificationPrefs: { enableSmsRenewals: v } })
          }
        />
        <FlagRow
          label="In-app notifications"
          hint="Automated inbox messages for renewals, payments, and tickets."
          checked={prefs.enableInApp}
          onChange={(v) =>
            save.mutate({ notificationPrefs: { enableInApp: v } })
          }
        />
        <div className="grid gap-3 md:grid-cols-2 pt-2">
          <Field label="NetPort sender ID">
            <Input
              value={senderId}
              onChange={(e) => setSenderId(e.target.value)}
              placeholder="NETPORT or your brand"
              onBlur={() => {
                if ((config.sms?.senderId ?? "") !== senderId.trim()) {
                  save.mutate({ sms: { senderId: senderId.trim() || null } });
                }
              }}
            />
          </Field>
          <Field label="Channel preference order">
            <Select
              value={(prefs.channelOrder ?? ["in_app", "sms"]).join(",")}
              onValueChange={(v) =>
                save.mutate({
                  notificationPrefs: {
                    channelOrder: v.split(",") as ("in_app" | "sms")[],
                  },
                })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="in_app,sms">
                  In-app first, then SMS
                </SelectItem>
                <SelectItem value="sms,in_app">
                  SMS first, then in-app
                </SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
      </div>
    </article>
  );
}

function DomainsSection({
  tlsAutomationConfigured,
}: {
  tlsAutomationConfigured: boolean;
}) {
  const qc = useQueryClient();
  const { data: domains, isLoading } = useQuery({
    queryKey: ["admin", "domains"],
    queryFn: adminApi.listDomains,
  });
  const [hostname, setHostname] = useState("");
  const [open, setOpen] = useState<boolean | null>(null);
  const cnameTarget = domains?.[0]?.cnameTarget ?? "cname.vercel-dns.com";
  const hasDomains = (domains ?? []).length > 0;
  const panelOpen = open ?? hasDomains;

  const add = useMutation({
    mutationFn: () => adminApi.addDomain(hostname.trim().toLowerCase()),
    onSuccess: () => {
      toast({
        title: "Domain added",
        description: "Create the CNAME record, then click Verify.",
      });
      qc.invalidateQueries({ queryKey: ["admin", "domains"] });
      setHostname("");
    },
    onError: (e) =>
      toast({
        title: "Couldn't add domain",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  const verify = useMutation({
    mutationFn: (id: string) => adminApi.verifyDomain(id),
    onSuccess: (d) => {
      let description =
        d.status === "active"
          ? `${d.hostname} is live for NetPort.`
          : (d.lastError ?? "Check DNS and try again.");
      if (d.status === "active") {
        if (!d.tlsAutomationConfigured) {
          description +=
            " TLS automation not configured — add the hostname in Vercel → Domains for HTTPS.";
        } else if (d.tlsAttached) {
          description +=
            " Attached on Vercel; certificate will provision shortly.";
        } else if (d.tlsError) {
          description += ` Vercel TLS attach failed: ${d.tlsError}`;
        }
      }
      toast({
        title: d.status === "active" ? "Domain verified" : "Not verified yet",
        description,
        variant:
          d.status === "active" &&
          !(d.tlsAutomationConfigured && d.tlsAttached === false)
            ? "default"
            : "destructive",
      });
      qc.invalidateQueries({ queryKey: ["admin", "domains"] });
    },
    onError: (e) =>
      toast({
        title: "Verify failed",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => adminApi.deleteDomain(id),
    onSuccess: () => {
      toast({ title: "Domain removed" });
      qc.invalidateQueries({ queryKey: ["admin", "domains"] });
    },
    onError: (e) =>
      toast({
        title: "Couldn't remove",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  const copy = async (text: string) => {
    await navigator.clipboard?.writeText(text).catch(() => undefined);
    toast({ title: "Copied" });
  };

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <SectionHeader
        icon={Globe}
        title="Custom domain (optional)"
        subtitle="Full white-label hostname — only if you need portal.yourisp.co.ke"
      />

      <p className="mt-3 text-xs text-muted-foreground">
        Most teams only need the included{" "}
        <span className="font-mono">{"{slug}"}</span> subdomain and PWA above.
        Configure a custom domain when you want subscribers on your own
        hostname.
      </p>

      <Collapsible open={panelOpen} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="mt-3">
            <ChevronDown className="mr-1 h-3.5 w-3.5" />
            {panelOpen
              ? "Hide custom domain setup"
              : "Show custom domain setup"}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-4 space-y-4">
          {!tlsAutomationConfigured && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
              <p className="font-semibold text-foreground">
                TLS automation not configured
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                After CNAME verify, someone must still add the hostname in{" "}
                <span className="font-medium text-foreground">
                  Vercel → Project → Domains
                </span>{" "}
                so HTTPS is issued. Platform ops can set{" "}
                <span className="font-mono">VERCEL_TOKEN</span> +{" "}
                <span className="font-mono">VERCEL_PROJECT_ID</span> on the API
                to automate this.
              </p>
            </div>
          )}

          <div className="rounded-lg border border-dashed border-border bg-muted/30 p-4 text-sm">
            <p className="font-semibold">DNS steps</p>
            <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs text-muted-foreground">
              <li>
                At your DNS provider, create a{" "}
                <span className="font-medium text-foreground">CNAME</span> for
                the hostname (e.g. <span className="font-mono">portal</span>)
                pointing to{" "}
                <button
                  type="button"
                  className="inline-flex items-center gap-1 font-mono text-foreground hover:underline"
                  onClick={() => copy(cnameTarget)}
                >
                  {cnameTarget} <Copy className="h-3 w-3" />
                </button>
              </li>
              {tlsAutomationConfigured ? (
                <li>
                  Click{" "}
                  <span className="font-medium text-foreground">Verify</span>{" "}
                  below — NetPort will attach the hostname on Vercel and request
                  a TLS certificate.
                </li>
              ) : (
                <li>
                  In Vercel → Project → Domains, add the same hostname (or ask
                  NetPort support to attach it).
                </li>
              )}
              <li>
                Add the hostname below. We then show a{" "}
                <span className="font-medium text-foreground">TXT</span> record that proves the domain is yours:
                create it, then click <span className="font-medium text-foreground">Verify</span>.
              </li>
            </ol>
          </div>

          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (hostname.trim()) add.mutate();
            }}
          >
            <Input
              placeholder="portal.yourisp.co.ke"
              value={hostname}
              onChange={(e) => setHostname(e.target.value)}
              className="font-mono text-sm"
              autoCapitalize="none"
            />
            <Button type="submit" disabled={add.isPending || !hostname.trim()}>
              <Plus className="mr-1 h-4 w-4" />
              {add.isPending ? "Adding…" : "Add domain"}
            </Button>
          </form>

          {isLoading ? (
            <Skeleton className="h-20 w-full rounded-lg" />
          ) : (domains ?? []).length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No custom domains yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {(domains as CustomDomain[]).map((d) => (
                <li
                  key={d.id}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-surface-sunken p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="truncate font-mono text-sm font-medium">
                      {d.hostname}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <Badge
                        variant={
                          d.status === "active"
                            ? "default"
                            : d.status === "failed"
                              ? "destructive"
                              : "secondary"
                        }
                      >
                        {d.status}
                      </Badge>
                      {d.lastError && (
                        <span className="text-2xs text-destructive">
                          {d.lastError}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-2xs text-muted-foreground">
                      CNAME → <span className="font-mono">{d.cnameTarget}</span>
                    </p>
                    {d.status !== "active" && (
                      <p className="mt-1 break-all text-2xs text-muted-foreground">
                        TXT <span className="font-mono">{d.txtName}</span> →{" "}
                        <button type="button" className="inline-flex items-center gap-1 text-left font-mono text-foreground hover:underline" onClick={() => copy(d.txtValue)}>
                          {d.txtValue} <Copy className="h-3 w-3 shrink-0" />
                        </button>
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {d.status !== "active" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={verify.isPending}
                        onClick={() => verify.mutate(d.id)}
                      >
                        <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Verify
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(d.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CollapsibleContent>
      </Collapsible>
    </article>
  );
}

function CollectionAccountsSection({
  accounts,
}: {
  accounts: CollectionAccount[];
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<CollectionAccountInput>({
    type: "paybill",
    shortcode: "",
    tillNumber: null,
    displayName: "",
    collectionMode: "instructions_only",
    environment: "sandbox",
    isDefault: accounts.length === 0,
    isActive: true,
  });

  const isPaystack = form.type === "paystack";
  const create = useMutation({
    mutationFn: () =>
      adminApi.createCollectionAccount(
        isPaystack
          ? {
              type: "paystack",
              displayName: form.displayName,
              collectionMode: "stk_live",
              paystackSecretKey: form.paystackSecretKey?.trim() || undefined,
              paystackWebhookSecret:
                form.paystackWebhookSecret?.trim() || undefined,
              isDefault: form.isDefault,
              isActive: true,
            }
          : {
              ...form,
              paystackSecretKey: undefined,
              paystackWebhookSecret: undefined,
              tillNumber:
                form.type === "till" ? form.tillNumber || form.shortcode : null,
              consumerKey: form.consumerKey || undefined,
              consumerSecret: form.consumerSecret || undefined,
              passkey: form.passkey || undefined,
            },
      ),
    onSuccess: () => {
      toast({ title: "Collection account added" });
      qc.invalidateQueries({ queryKey: ["admin", "collection-accounts"] });
      setOpen(false);
    },
    onError: (e) =>
      toast({
        title: "Couldn't add account",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  const registerC2b = useMutation({
    mutationFn: (id: string) => adminApi.registerC2b(id),
    onSuccess: (r) =>
      toast({
        title: r.ok ? "C2B registered" : "Registration issue",
        description: r.message,
      }),
    onError: (e) =>
      toast({
        title: "C2B register failed",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  const test = useMutation({
    mutationFn: (id: string) => adminApi.testCollectionAccount(id),
    onSuccess: (r) =>
      toast({
        title: r.ok ? "Credentials OK" : "Test failed",
        description: r.message,
        variant: r.ok ? "default" : "destructive",
      }),
    onError: (e) =>
      toast({
        title: "Test failed",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <SectionHeader
          icon={CreditCard}
          title="M-Pesa collection accounts"
          subtitle="Your Paybill or Till — funds settle to you, never through NetPort"
        />
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Plus className="mr-1 h-4 w-4" /> Add account
        </Button>
      </div>

      <div className="space-y-3">
        {accounts.length === 0 && (
          <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            No collection account yet. Add a <strong>Paybill</strong> so C2B can
            match by account number.
          </p>
        )}
        {accounts.map((a) => (
          <div
            key={a.id}
            className="rounded-lg border border-border bg-surface-sunken p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">{a.displayName}</p>
                  <Badge
                    variant={
                      a.type === "paybill"
                        ? "default"
                        : a.type === "paystack"
                          ? "outline"
                          : "warning"
                    }
                    className="capitalize"
                  >
                    {a.type}
                  </Badge>
                  {a.isDefault && <Badge variant="outline">Default</Badge>}
                  {!a.isActive && <Badge variant="neutral">Inactive</Badge>}
                </div>
                {a.type === "paystack" ? (
                  <>
                    <p className="mt-1 text-sm">
                      M-Pesa prompts via Paystack · key{" "}
                      {a.credentials.paystackSecretKey.configured
                        ? `…${a.credentials.paystackSecretKey.last4}`
                        : "missing"}
                      {!a.credentials.paystackWebhookSecret.configured &&
                        " · no webhook signing secret (legacy signatures only)"}
                    </p>
                    <WebhookUrl url={a.paystackWebhookUrl ?? ""} />
                  </>
                ) : (
                  <>
                    <p className="mt-1 font-mono text-sm">
                      {a.type === "paybill"
                        ? `Paybill ${a.shortcode}`
                        : `Store ${a.shortcode} · Till ${a.tillNumber ?? "—"}`}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Mode: {a.collectionMode.replace(/_/g, " ")} ·{" "}
                      {a.environment} · credentials{" "}
                      {a.credentials.consumerKey.configured
                        ? "configured"
                        : "missing"}
                    </p>
                  </>
                )}
                {a.c2bLastError && (
                  <p className="mt-1 text-xs text-danger">{a.c2bLastError}</p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => test.mutate(a.id)}
                >
                  Test
                </Button>
                {a.type !== "paystack" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => registerC2b.mutate(a.id)}
                  >
                    Register C2B
                  </Button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add M-Pesa collection account</DialogTitle>
            <DialogDescription>
              Prefer <strong>Paybill</strong>. For Till you must enter both the
              Store/HO number and the Till number (Daraja 2028 if mismatched).
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1.5">
              <Label>Type</Label>
              <Select
                value={form.type}
                onValueChange={(v) =>
                  setForm((f) => ({
                    ...f,
                    type: v as CollectionAccountInput["type"],
                  }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="paybill">Paybill (recommended)</SelectItem>
                  <SelectItem value="till">Till / Buy Goods</SelectItem>
                  <SelectItem value="paystack">
                    Paystack (start today, no Daraja)
                  </SelectItem>
                </SelectContent>
              </Select>
              {isPaystack && (
                <p className="text-xs text-muted-foreground">
                  Customers get an M-Pesa prompt; Paystack collects and pays out
                  to your bank on its settlement schedule, after its fee. Direct
                  Paybill via Daraja has no middleman fee and settles instantly.
                  Switch any time.
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label>Display name</Label>
              <Input
                value={form.displayName}
                onChange={(e) =>
                  setForm((f) => ({ ...f, displayName: e.target.value }))
                }
                placeholder="Main Paybill"
              />
            </div>
            {isPaystack ? (
              <div className="grid gap-3">
                <Field label="Paystack secret key (Settings → API keys)">
                  <Input
                    type="password"
                    placeholder="sk_live_…"
                    value={form.paystackSecretKey ?? ""}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        paystackSecretKey: e.target.value,
                      }))
                    }
                    autoComplete="off"
                    className="font-mono"
                  />
                </Field>
                <Field label="Webhook signing secret (recommended)">
                  <Input
                    type="password"
                    placeholder="whsec_…"
                    value={form.paystackWebhookSecret ?? ""}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        paystackWebhookSecret: e.target.value,
                      }))
                    }
                    autoComplete="off"
                    className="font-mono"
                  />
                </Field>
                <p className="text-xs text-muted-foreground">
                  After saving, paste the webhook URL shown on the account into
                  Paystack.
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>
                      {form.type === "till"
                        ? "Store / HO number"
                        : "Paybill number"}
                    </Label>
                    <Input
                      value={form.shortcode ?? ""}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, shortcode: e.target.value }))
                      }
                      className="font-mono"
                      inputMode="numeric"
                    />
                  </div>
                  {form.type === "till" && (
                    <div className="space-y-1.5">
                      <Label>Till number</Label>
                      <Input
                        value={form.tillNumber ?? ""}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, tillNumber: e.target.value }))
                        }
                        className="font-mono"
                        inputMode="numeric"
                      />
                    </div>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label>Collection mode</Label>
                  <Select
                    value={form.collectionMode}
                    onValueChange={(v) =>
                      setForm((f) => ({
                        ...f,
                        collectionMode:
                          v as CollectionAccountInput["collectionMode"],
                      }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="instructions_only">
                        Instructions only (show Paybill + account)
                      </SelectItem>
                      <SelectItem value="c2b_confirmation">
                        C2B confirmation
                      </SelectItem>
                      <SelectItem value="stk_live">STK live</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-3">
                  <Field label="Consumer key (optional until STK/C2B)">
                    <Input
                      type="password"
                      value={form.consumerKey ?? ""}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, consumerKey: e.target.value }))
                      }
                      autoComplete="off"
                    />
                  </Field>
                  <Field label="Consumer secret">
                    <Input
                      type="password"
                      value={form.consumerSecret ?? ""}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          consumerSecret: e.target.value,
                        }))
                      }
                      autoComplete="off"
                    />
                  </Field>
                  <Field label="Passkey">
                    <Input
                      type="password"
                      value={form.passkey ?? ""}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, passkey: e.target.value }))
                      }
                      autoComplete="off"
                    />
                  </Field>
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={
                !form.displayName.trim() ||
                (isPaystack
                  ? !/^sk_(live|test)_\w{16,}$/.test(
                      form.paystackSecretKey?.trim() ?? "",
                    )
                  : !form.shortcode?.trim()) ||
                (form.type === "till" && !form.tillNumber) ||
                create.isPending
              }
              onClick={() => create.mutate()}
            >
              {create.isPending ? "Saving…" : "Add account"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}

/** Webhook URL the ISP pastes into their Paystack dashboard. */
function WebhookUrl({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 flex max-w-full items-center gap-2">
      <code className="truncate rounded bg-muted px-2 py-1 text-xs">{url}</code>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 shrink-0"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            toast({
              title: "Copy failed",
              description: "Select the URL and copy it manually.",
              variant: "destructive",
            });
          }
        }}
      >
        {copied ? "Copied" : "Copy webhook URL"}
      </Button>
    </div>
  );
}

function BankAccountsSection({
  accounts,
}: {
  accounts: Awaited<ReturnType<typeof adminApi.listBankAccounts>>;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const empty: BankAccountInput = {
    bankName: "",
    accountName: "",
    accountNumber: "",
    branch: null,
    swiftCode: null,
    bankPaybill: null,
    instructions: null,
    isActive: true,
    sortOrder: 0,
  };
  const [form, setForm] = useState<BankAccountInput>(empty);

  const create = useMutation({
    mutationFn: () => adminApi.createBankAccount(form),
    onSuccess: () => {
      toast({ title: "Bank account added" });
      qc.invalidateQueries({ queryKey: ["admin", "bank-accounts"] });
      setOpen(false);
      setForm(empty);
    },
    onError: (e) =>
      toast({
        title: "Couldn't add bank",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => adminApi.deleteBankAccount(id),
    onSuccess: () => {
      toast({ title: "Bank account removed" });
      qc.invalidateQueries({ queryKey: ["admin", "bank-accounts"] });
    },
    onError: (e) =>
      toast({
        title: "Couldn't remove",
        description: errorMessage(e),
        variant: "destructive",
      }),
  });

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <SectionHeader
          icon={Landmark}
          title="Bank details"
          subtitle="Your ISP receiving accounts only — shown as pay instructions. Never store subscriber bank passwords or card PAN."
        />
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Plus className="mr-1 h-4 w-4" /> Add bank
        </Button>
      </div>
      <div className="space-y-3">
        {accounts.length === 0 && (
          <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            No bank accounts. Add one if you collect via bank transfer or a
            bank&apos;s paybill.
          </p>
        )}
        {accounts.map((b) => (
          <div
            key={b.id}
            className="flex items-start justify-between gap-3 rounded-lg border border-border bg-surface-sunken p-4"
          >
            <div>
              <p className="font-semibold">
                {b.bankName} · {b.accountName}
              </p>
              <p className="font-mono text-sm">{b.accountNumber}</p>
              {b.bankPaybill && (
                <p className="text-xs text-muted-foreground">
                  Bank paybill {b.bankPaybill}
                </p>
              )}
              {b.instructions && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {b.instructions}
                </p>
              )}
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="text-danger"
              onClick={() => {
                if (confirm(`Remove ${b.bankName} account?`))
                  remove.mutate(b.id);
              }}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add bank account</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <Field label="Bank name">
              <Input
                value={form.bankName}
                onChange={(e) =>
                  setForm((f) => ({ ...f, bankName: e.target.value }))
                }
                placeholder="Equity Bank"
              />
            </Field>
            <Field label="Account name">
              <Input
                value={form.accountName}
                onChange={(e) =>
                  setForm((f) => ({ ...f, accountName: e.target.value }))
                }
              />
            </Field>
            <Field label="Account number">
              <Input
                value={form.accountNumber}
                onChange={(e) =>
                  setForm((f) => ({ ...f, accountNumber: e.target.value }))
                }
                className="font-mono"
              />
            </Field>
            <Field label="Bank paybill (optional)">
              <Input
                value={form.bankPaybill ?? ""}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    bankPaybill: e.target.value || null,
                  }))
                }
                className="font-mono"
              />
            </Field>
            <Field label="Instructions">
              <Textarea
                rows={2}
                value={form.instructions ?? ""}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    instructions: e.target.value || null,
                  }))
                }
                placeholder="Use account number as reference"
              />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={
                !form.bankName ||
                !form.accountName ||
                !form.accountNumber ||
                create.isPending
              }
              onClick={() => create.mutate()}
            >
              {create.isPending ? "Saving…" : "Add bank"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
      {error && <p className="text-xs font-medium text-danger">{error}</p>}
    </div>
  );
}

function FlagRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-sunken p-4">
      <div>
        <p className="font-semibold">{label}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch checked={!!checked} onCheckedChange={onChange} />
    </div>
  );
}
