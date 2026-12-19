import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, Check, CheckCircle2, Circle, Layers, Loader2, Network, RefreshCw, Wifi,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { routerApi } from "@/lib/router-api";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CodeBlock } from "./CopyButton";
import { toast } from "@/hooks/use-toast";
import type {
  ConfigIssue, NasDevice, NasNetworkConfig, NasRole, OnboardingCommand, OnboardingStatus, RouterSetupInfo,
} from "@/lib/router-types";

type ServiceRole = Exclude<NasRole, "core">;
type Step = "basics" | "network" | "connect";

const ROLES: { value: ServiceRole; title: string; body: string; icon: typeof Wifi }[] = [
  { value: "pppoe", title: "PPPoE", body: "Home and business lines with a username and password.", icon: Network },
  { value: "hotspot", title: "Hotspot", body: "Pay-as-you-go Wi-Fi with a branded login page.", icon: Wifi },
  { value: "both", title: "Both", body: "PPPoE and hotspot on separate ports of one router.", icon: Layers },
];

const NEW_SITE = "__new__";
const NO_SITE = "__none__";

/** Keeps the services the role asks for, filling in defaults for any that were switched off. */
function configFor(role: ServiceRole, current: NasNetworkConfig, defaults: RouterSetupInfo["defaults"]): NasNetworkConfig {
  const d = defaults[role === "both" ? "both" : role];
  return {
    ...current,
    pppoe: role === "hotspot" ? null : (current.pppoe ?? d.pppoe ?? defaults.both.pppoe),
    hotspot: role === "pppoe" ? null : (current.hotspot ?? d.hotspot ?? defaults.both.hotspot),
  };
}

/** Usable subscriber addresses in a pool (network, gateway and broadcast excluded). */
function poolSize(cidr: string): number | null {
  const m = /^\d{1,3}(\.\d{1,3}){3}\/(\d{1,2})$/.exec(cidr.trim());
  if (!m) return null;
  const prefix = Number(m[2]);
  return prefix >= 8 && prefix <= 30 ? 2 ** (32 - prefix) - 3 : null;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function useCountdown(until: string | null | undefined): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  if (!until) return null;
  const left = Math.max(0, new Date(until).getTime() - now);
  if (left === 0) return null;
  const m = Math.floor(left / 60_000);
  const s = Math.floor((left % 60_000) / 1000);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export interface RouterSetupWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Resume an existing router at the connect step (re-issues a fresh command). */
  resume?: NasDevice | null;
}

export function RouterSetupWizard({ open, onOpenChange, resume }: RouterSetupWizardProps) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("basics");
  const [name, setName] = useState("");
  const [siteChoice, setSiteChoice] = useState<string>(NO_SITE);
  const [newSiteName, setNewSiteName] = useState("");
  const [role, setRole] = useState<ServiceRole>("pppoe");
  const [expected, setExpected] = useState("");
  const [useRadius, setUseRadius] = useState(true);
  const [config, setConfig] = useState<NasNetworkConfig | null>(null);
  const [connect, setConnect] = useState<{ nas: NasDevice; cmd: OnboardingCommand } | null>(null);

  const info = useQuery({ queryKey: ["admin", "router-setup-info"], queryFn: routerApi.setupInfo, enabled: open, staleTime: 5 * 60_000 });
  const sites = useQuery({ queryKey: ["admin", "sites"], queryFn: routerApi.listSites, enabled: open });

  // Fresh wizard each time it opens; resuming jumps to the connect step with a new command.
  useEffect(() => {
    if (!open) return;
    setStep(resume ? "connect" : "basics");
    setConnect(null);
    if (!resume) {
      setName("");
      setSiteChoice(NO_SITE);
      setNewSiteName("");
      setRole("pppoe");
      setExpected("");
      setUseRadius(true);
      setConfig(null);
    }
  }, [open, resume]);

  useEffect(() => {
    if (info.data && !config) setConfig(info.data.defaults.pppoe);
  }, [info.data, config]);

  const reissue = useMutation({
    mutationFn: (nas: NasDevice) => routerApi.reissueSetupCommand(nas.id).then((cmd) => ({ nas, cmd })),
    onSuccess: setConnect,
    onError: (e) => toast({ title: "Couldn't create a setup command", description: errorMessage(e), variant: "destructive" }),
  });
  useEffect(() => {
    if (open && resume && !connect && !reissue.isPending) reissue.mutate(resume);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per resume
  }, [open, resume]);

  const chooseRole = (r: ServiceRole) => {
    setRole(r);
    if (info.data && config) setConfig(configFor(r, config, info.data.defaults));
  };

  // Live validation against the server's rules (same checks the save runs).
  const expectedNum = Number(expected) > 0 ? Number(expected) : undefined;
  const debounced = useDebounced(config, 350);
  const check = useQuery({
    queryKey: ["admin", "router-check-config", role, debounced, expectedNum],
    queryFn: () => routerApi.checkConfig(role, debounced!, expectedNum),
    enabled: open && step === "network" && !!debounced,
    placeholderData: (prev) => prev,
  });
  const issues = check.data?.issues ?? [];
  const errors = issues.filter((i) => i.level === "error");
  const issuesFor = (field: string) => issues.filter((i) => i.field === field);
  // Fields with an input on screen show their own issues; the rest are listed below the form.
  const shownFields = [
    "wanInterface", "wan2Interface",
    ...(config?.pppoe ? ["pppoe.interface", "pppoe.poolCidr"] : []),
    ...(config?.hotspot ? ["hotspot.interface", "hotspot.poolCidr", "hotspot.dnsName", "hotspot.leaseTime"] : []),
  ];
  const generalIssues = issues.filter((i) => !shownFields.includes(i.field));

  const create = useMutation({
    mutationFn: async () => {
      let siteId: string | null = null;
      if (siteChoice === NEW_SITE) {
        siteId = (await routerApi.createSite({ name: newSiteName.trim() })).id;
      } else if (siteChoice !== NO_SITE) {
        siteId = siteChoice;
      }
      return routerApi.setupRouter({
        name: name.trim(),
        siteId,
        role,
        mode: useRadius ? "radius" : "api",
        networkConfig: config!,
        expectedSubscribers: expectedNum,
      });
    },
    onSuccess: (r) => {
      setConnect({ nas: r.router, cmd: { command: r.command, expiresAt: r.expiresAt } });
      setStep("connect");
      qc.invalidateQueries({ queryKey: ["admin", "nas"] });
      qc.invalidateQueries({ queryKey: ["admin", "sites"] });
    },
    onError: (e) => toast({ title: "Couldn't create the router", description: errorMessage(e), variant: "destructive" }),
  });

  const basicsValid = name.trim().length >= 2 && (siteChoice !== NEW_SITE || newSiteName.trim().length >= 2);
  const unavailable = info.data && !info.data.available;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{resume ? `Connect ${resume.name}` : "Set up a MikroTik router"}</DialogTitle>
          <DialogDescription>
            {step === "connect"
              ? "Paste one line into the router terminal. NetPort does the rest and shows progress here."
              : "Three short steps. Nothing changes on the router until you paste the command at the end."}
          </DialogDescription>
        </DialogHeader>

        {!resume && <Stepper step={step} />}

        {unavailable && (
          <div className="flex gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <span>
              Router setup isn&apos;t switched on for this NetPort server yet (no hub configured). You can prepare the
              router now; the command will work once your administrator adds a hub.
            </span>
          </div>
        )}

        {step === "basics" && (
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rs-name">Router name</Label>
                <Input id="rs-name" autoFocus placeholder="e.g. Kasarani tower" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
              </div>
              <div className="space-y-1.5">
                <Label>Site</Label>
                <Select value={siteChoice} onValueChange={setSiteChoice}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_SITE}>No site</SelectItem>
                    {(sites.data ?? []).map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                    <SelectItem value={NEW_SITE}>+ New site…</SelectItem>
                  </SelectContent>
                </Select>
                {siteChoice === NEW_SITE && (
                  <Input placeholder="Site name, e.g. Roysambu POP" value={newSiteName} onChange={(e) => setNewSiteName(e.target.value)} maxLength={60} />
                )}
              </div>
            </div>

            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">What will this router serve?</legend>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
                {ROLES.map((r) => (
                  <button
                    key={r.value}
                    type="button"
                    role="radio"
                    aria-checked={role === r.value}
                    onClick={() => chooseRole(r.value)}
                    className={cn(
                      "rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      role === r.value ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50",
                    )}
                  >
                    <r.icon className={cn("mb-2 h-5 w-5", role === r.value ? "text-primary" : "text-muted-foreground")} />
                    <div className="text-sm font-medium">{r.title}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{r.body}</div>
                  </button>
                ))}
              </div>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rs-expected">Expected subscribers <span className="text-muted-foreground">(optional)</span></Label>
                <Input id="rs-expected" inputMode="numeric" placeholder="e.g. 300" value={expected} onChange={(e) => setExpected(e.target.value.replace(/\D/g, "").slice(0, 6))} />
                <p className="text-xs text-muted-foreground">We warn you if the address pool is too small.</p>
              </div>
              <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                <div>
                  <div className="text-sm font-medium">NetPort RADIUS</div>
                  <p className="text-xs text-muted-foreground">
                    Recommended. Logins, speeds and expiry are decided live; nothing to sync to the router.
                  </p>
                </div>
                <Switch checked={useRadius} onCheckedChange={setUseRadius} aria-label="Use NetPort RADIUS" />
              </div>
            </div>
          </div>
        )}

        {step === "network" && config && (
          <div className="space-y-5">
            <p className="text-sm text-muted-foreground">
              The defaults suit a fresh router. Change them only to match cabling or an existing address plan.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Internet (WAN) port" hint="Where the upstream line plugs in." issues={issuesFor("wanInterface")}>
                <Input value={config.wanInterface} onChange={(e) => setConfig({ ...config, wanInterface: e.target.value })} />
              </Field>
              <Field label="Second internet line" hint="Optional, for failover." issues={issuesFor("wan2Interface")}>
                <Input placeholder="e.g. ether2" value={config.wan2Interface ?? ""} onChange={(e) => setConfig({ ...config, wan2Interface: e.target.value.trim() || null })} />
              </Field>
            </div>

            {config.pppoe && (
              <ServiceBlock title="PPPoE" icon={Network}>
                <Field label="Port or bridge" issues={issuesFor("pppoe.interface")}>
                  <Input value={config.pppoe.interface} onChange={(e) => setConfig({ ...config, pppoe: { ...config.pppoe!, interface: e.target.value } })} />
                </Field>
                <Field label="Subscriber address pool" hint={poolHint(config.pppoe.poolCidr)} issues={issuesFor("pppoe.poolCidr")}>
                  <Input className="font-mono" value={config.pppoe.poolCidr} onChange={(e) => setConfig({ ...config, pppoe: { ...config.pppoe!, poolCidr: e.target.value } })} />
                </Field>
              </ServiceBlock>
            )}

            {config.hotspot && (
              <ServiceBlock title="Hotspot" icon={Wifi}>
                <Field label="Port or bridge" issues={issuesFor("hotspot.interface")}>
                  <Input value={config.hotspot.interface} onChange={(e) => setConfig({ ...config, hotspot: { ...config.hotspot!, interface: e.target.value } })} />
                </Field>
                <Field label="Device address pool" hint={poolHint(config.hotspot.poolCidr)} issues={issuesFor("hotspot.poolCidr")}>
                  <Input className="font-mono" value={config.hotspot.poolCidr} onChange={(e) => setConfig({ ...config, hotspot: { ...config.hotspot!, poolCidr: e.target.value } })} />
                </Field>
                <Field label="Login page address" hint="Shown in the phone's browser bar." issues={issuesFor("hotspot.dnsName")}>
                  <Input value={config.hotspot.dnsName} onChange={(e) => setConfig({ ...config, hotspot: { ...config.hotspot!, dnsName: e.target.value } })} />
                </Field>
                <Field label="Address lease" hint="Like 30m or 1h." issues={issuesFor("hotspot.leaseTime")}>
                  <Input value={config.hotspot.leaseTime} onChange={(e) => setConfig({ ...config, hotspot: { ...config.hotspot!, leaseTime: e.target.value } })} />
                </Field>
              </ServiceBlock>
            )}

            <Issues issues={generalIssues} anyIssues={issues.length > 0} checking={check.isFetching} />
          </div>
        )}

        {step === "connect" && (
          connect ? <ConnectStep nas={connect.nas} cmd={connect.cmd} onReissue={() => reissue.mutate(connect.nas)} reissuing={reissue.isPending} onDone={() => onOpenChange(false)} />
            : <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Preparing a setup command…</div>
        )}

        {step !== "connect" && (
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="ghost" onClick={() => (step === "network" ? setStep("basics") : onOpenChange(false))}>
              {step === "network" ? "Back" : "Cancel"}
            </Button>
            {step === "basics" ? (
              <Button disabled={!basicsValid || !config} onClick={() => setStep("network")}>Next: network</Button>
            ) : (
              <Button disabled={errors.length > 0 || check.isFetching || create.isPending} onClick={() => create.mutate()}>
                {create.isPending ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Creating…</> : "Create & get command"}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function poolHint(cidr: string): string {
  const n = poolSize(cidr);
  return n === null ? "A private range like 10.20.0.0/16." : `${n.toLocaleString()} addresses for subscribers.`;
}

function Stepper({ step }: { step: Step }) {
  const steps: { key: Step; label: string }[] = [
    { key: "basics", label: "Router" },
    { key: "network", label: "Network" },
    { key: "connect", label: "Connect" },
  ];
  const at = steps.findIndex((s) => s.key === step);
  return (
    <ol className="flex items-center gap-2 text-xs" aria-label="Setup progress">
      {steps.map((s, i) => (
        <li key={s.key} className="flex flex-1 items-center gap-2" aria-current={i === at ? "step" : undefined}>
          <span
            className={cn(
              "flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium",
              i < at && "border-primary bg-primary text-primary-foreground",
              i === at && "border-primary text-primary",
              i > at && "border-border text-muted-foreground",
            )}
          >
            {i < at ? <Check className="h-3.5 w-3.5" /> : i + 1}
          </span>
          <span className={cn(i === at ? "font-medium text-foreground" : "text-muted-foreground")}>{s.label}</span>
          {i < steps.length - 1 && <span className="h-px flex-1 bg-border" />}
        </li>
      ))}
    </ol>
  );
}

function ServiceBlock({ title, icon: Icon, children }: { title: string; icon: typeof Wifi; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border p-4">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-medium"><Icon className="h-4 w-4 text-muted-foreground" /> {title}</h3>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Field({ label, hint, issues = [], children }: { label: string; hint?: string; issues?: ConfigIssue[]; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
      {issues.length ? (
        issues.map((i) => (
          <p key={i.message} role={i.level === "error" ? "alert" : undefined} className={cn("text-xs", i.level === "error" ? "text-danger" : "text-warning")}>
            {i.message}
          </p>
        ))
      ) : (
        hint && <p className="text-xs text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

/** Issues not attached to a single field (overlaps, shared ports, capacity). */
function Issues({ issues, anyIssues, checking }: { issues: ConfigIssue[]; anyIssues: boolean; checking: boolean }) {
  if (!issues.length) {
    if (anyIssues && !checking) return null;
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
        {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 text-success" />}
        {checking ? "Checking the design…" : "No conflicts with your other ranges or the NetPort tunnel."}
      </p>
    );
  }
  return (
    <ul className="space-y-1.5" aria-live="polite">
      {issues.map((i) => (
        <li key={`${i.field}:${i.message}`} className={cn("flex gap-2 rounded-lg p-2.5 text-xs", i.level === "error" ? "bg-danger/10 text-danger" : "bg-warning/10 text-foreground")}>
          <AlertTriangle className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", i.level === "error" ? "text-danger" : "text-warning")} />
          {i.message}
        </li>
      ))}
    </ul>
  );
}

function ConnectStep({
  nas, cmd, onReissue, reissuing, onDone,
}: { nas: NasDevice; cmd: OnboardingCommand; onReissue: () => void; reissuing: boolean; onDone: () => void }) {
  const qc = useQueryClient();
  const left = useCountdown(cmd.expiresAt);

  const status = useQuery({
    queryKey: ["admin", "router-onboarding", nas.id],
    queryFn: () => routerApi.onboardingStatus(nas.id),
    // Poll briskly until the router reports in, then stop.
    refetchInterval: (q) => (q.state.data?.router.online ? false : 3000),
    refetchIntervalInBackground: false,
  });
  const done = status.data?.router.online ?? false;
  const scriptFetched = status.data?.checks.find((c) => c.key === "script")?.done ?? false;

  useEffect(() => {
    if (done) qc.invalidateQueries({ queryKey: ["admin", "nas"] });
  }, [done, qc]);

  return (
    <div className="space-y-5">
      {!done && (
        <ol className="space-y-1 text-sm text-muted-foreground">
          <li>1. Open the router in Winbox or WebFig and click <strong className="text-foreground">New Terminal</strong>.</li>
          <li>2. Paste the command below and press Enter. Keep the internet cable plugged in.</li>
        </ol>
      )}

      {!done && (
        <CodeBlock
          title={scriptFetched ? "Command used" : left ? <>Works once · expires in <span className="tabular-nums">{left}</span></> : <span className="text-danger">Expired</span>}
          text={cmd.command}
          dim={!left || scriptFetched}
          actions={
            <Button size="sm" variant="ghost" className="h-7" onClick={onReissue} disabled={reissuing}>
              <RefreshCw className={cn("mr-1 h-3.5 w-3.5", reissuing && "animate-spin")} /> New command
            </Button>
          }
        />
      )}

      <Checklist status={status.data} />

      {status.data?.lastError && !done && (
        <div className="flex gap-2 rounded-lg bg-danger/10 p-3 text-sm text-danger" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {status.data.lastError}
        </div>
      )}

      {done && status.data && (
        <div className="rounded-xl border border-success/40 bg-success/5 p-4">
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-5 w-5 text-success" /> {nas.name} is connected
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
            <Stat label="Model" value={status.data.router.board} />
            <Stat label="RouterOS" value={status.data.router.version} />
            <Stat label="CPU" value={status.data.lastSample?.cpuLoad != null ? `${status.data.lastSample.cpuLoad}%` : null} />
            <Stat label="Online now" value={String((status.data.lastSample?.activePppoe ?? 0) + (status.data.lastSample?.activeHotspot ?? 0))} />
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">
            Next: add packages, then create PPPoE accounts or open the hotspot. Subscribers on this router pay and reconnect automatically.
          </p>
        </div>
      )}

      <DialogFooter>
        <Button variant={done ? "default" : "outline"} onClick={onDone}>
          {done ? "Done" : "Finish later"}
        </Button>
      </DialogFooter>
    </div>
  );
}

function Checklist({ status }: { status: OnboardingStatus | undefined }) {
  const checks = useMemo(
    () => status?.checks ?? [
      { key: "script", label: "Router downloaded the setup script", done: false },
      { key: "registered", label: "Secure tunnel key received", done: false },
      { key: "heartbeat", label: "Router is reporting in", done: false },
    ],
    [status],
  );
  const firstPending = checks.findIndex((c) => !c.done);
  return (
    <ul className="space-y-2" aria-live="polite" aria-label="Setup progress">
      {checks.map((c, i) => (
        <li key={c.key} className="flex items-center gap-2.5 text-sm">
          {c.done ? (
            <CheckCircle2 className="h-[18px] w-[18px] text-success" />
          ) : i === firstPending ? (
            <Loader2 className="h-[18px] w-[18px] animate-spin text-primary" />
          ) : (
            <Circle className="h-[18px] w-[18px] text-muted-foreground/50" />
          )}
          <span className={cn(c.done ? "text-foreground" : i === firstPending ? "text-foreground" : "text-muted-foreground")}>{c.label}</span>
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate font-medium">{value ?? "—"}</dd>
    </div>
  );
}
