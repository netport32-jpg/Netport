import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  KeyRound, Loader2, ShieldAlert, Plus, Router,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { routerApi, scorePassword } from "@/lib/router-api";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import type { CustomerRouter, NasDevice } from "@/lib/router-types";
import { RouterSetupWizard } from "@/components/admin/network/RouterSetupWizard";
import { SitesRoutersPanel } from "@/components/admin/network/SitesRoutersPanel";
import { PaymentRoutingPanel } from "@/components/admin/network/PaymentRoutingPanel";
import { SwitchSystemPanel } from "@/components/admin/network/SwitchSystemPanel";

const VENDOR_LABEL: Record<string, string> = {
  mikrotik: "MikroTik",
  tplink: "TP-Link",
  huawei: "Huawei",
  zte: "ZTE",
  generic: "Generic",
};

export default function AdminRoutersPage() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const canManage = can("network.manage");
  // Script setup creates router credentials, so it also needs settings.manage (as the API does).
  const canSetup = canManage && can("settings.manage");
  const [wizard, setWizard] = useState<{ open: boolean; resume: NasDevice | null }>({ open: false, resume: null });

  const { data: routersPage, isLoading: loadingRouters } = useQuery({
    queryKey: ["admin", "routers"],
    queryFn: () => routerApi.pageRouters({ limit: 100 }),
  });
  const { data: nasList, isLoading: loadingNas } = useQuery({
    queryKey: ["admin", "nas"],
    queryFn: () => routerApi.listNas(),
  });
  const { data: recentCommands } = useQuery({
    queryKey: ["admin", "router-commands"],
    queryFn: () => routerApi.listCommands({ limit: 20 }),
  });

  const routers = routersPage?.data ?? [];
  const [wifiTarget, setWifiTarget] = useState<CustomerRouter | null>(null);
  const [pwd, setPwd] = useState("");
  const [nasOpen, setNasOpen] = useState(false);
  const [nasForm, setNasForm] = useState({
    name: "",
    host: "",
    port: "8729",
    useTls: true,
    apiUsername: "",
    apiPassword: "",
  });

  const strength = useMemo(() => scorePassword(pwd), [pwd]);
  const canSubmitWifi = pwd.length >= 8 && pwd.length <= 63 && /^[\x20-\x7E]+$/.test(pwd);

  const wifiReset = useMutation({
    mutationFn: () => routerApi.changeWifiPassword(wifiTarget!.customerId, pwd),
    onSuccess: (cmd) => {
      toast({
        title: cmd.status === "applied" ? "Wi-Fi password applied" : "Wi-Fi change queued",
        description:
          cmd.status === "applied"
            ? `Verified on ${wifiTarget?.ssid ?? "CPE"}.`
            : cmd.status === "queued_at_device"
              ? "Pending until the router checks in (TR-069)."
              : `Status: ${cmd.status}. We only show success after read-back.`,
      });
      setWifiTarget(null);
      setPwd("");
      qc.invalidateQueries({ queryKey: ["admin", "routers"] });
      qc.invalidateQueries({ queryKey: ["admin", "router-commands"] });
    },
    onError: (e) => toast({ title: "Couldn't queue Wi-Fi change", description: errorMessage(e), variant: "destructive" }),
  });

  const createNas = useMutation({
    mutationFn: () =>
      routerApi.createNas({
        name: nasForm.name.trim(),
        host: nasForm.host.trim(),
        port: Number(nasForm.port) || 8729,
        useTls: nasForm.useTls,
        apiUsername: nasForm.apiUsername.trim(),
        apiPassword: nasForm.apiPassword,
      }),
    onSuccess: () => {
      toast({ title: "NAS added" });
      setNasOpen(false);
      setNasForm({ name: "", host: "", port: "8729", useTls: true, apiUsername: "", apiPassword: "" });
      qc.invalidateQueries({ queryKey: ["admin", "nas"] });
    },
    onError: (e) => toast({ title: "Couldn't add NAS", description: errorMessage(e), variant: "destructive" }),
  });

  const testNas = useMutation({
    mutationFn: (id: string) => routerApi.testNas(id),
    onSuccess: (r) =>
      toast({
        title: r.ok ? "NAS reachable" : "NAS test failed",
        description: r.message,
        variant: r.ok ? "default" : "destructive",
      }),
    onError: (e) => toast({ title: "Test failed", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Routers</h1>
          <p className="text-sm text-muted-foreground">
            Your MikroTiks by site, customer Wi-Fi routers and the command queue. Suspend and restore for a single
            subscriber is on their profile.
          </p>
        </div>
        <div className="flex gap-2">
          {canManage && (
            <Button variant="outline" onClick={() => setNasOpen(true)}>
              <Plus className="mr-1 h-4 w-4" /> Add manually
            </Button>
          )}
          {canSetup && (
            <Button onClick={() => setWizard({ open: true, resume: null })}>
              <Router className="mr-1 h-4 w-4" /> Set up router
            </Button>
          )}
        </div>
      </header>

      <RouterSetupWizard
        open={wizard.open}
        resume={wizard.resume}
        onOpenChange={(open) => setWizard((w) => ({ ...w, open }))}
      />

      <Tabs defaultValue="nas">
        <TabsList>
          <TabsTrigger value="nas">Sites & routers</TabsTrigger>
          {can("settings.manage") && <TabsTrigger value="payments">Where payments go</TabsTrigger>}
          {can("network.manage") && can("settings.manage") && <TabsTrigger value="switch">Switch from another system</TabsTrigger>}
          <TabsTrigger value="cpe">Customer CPE</TabsTrigger>
          <TabsTrigger value="commands">Command queue</TabsTrigger>
        </TabsList>

        {can("settings.manage") && (
          <TabsContent value="payments" className="mt-4">
            <PaymentRoutingPanel />
          </TabsContent>
        )}

        {can("network.manage") && can("settings.manage") && (
          <TabsContent value="switch" className="mt-4">
            <SwitchSystemPanel />
          </TabsContent>
        )}

        <TabsContent value="cpe" className="mt-4">
          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            {loadingRouters ? (
              <div className="space-y-2 p-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 rounded-lg" />
                ))}
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-9 bg-surface-sunken text-xs font-medium">SSID</TableHead>
                    <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Customer</TableHead>
                    <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Vendor / model</TableHead>
                    <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Status</TableHead>
                    <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Last Wi-Fi change</TableHead>
                    <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {routers.map((r) => (
                    <TableRow key={r.id} className="h-11 hover:bg-accent/50">
                      <TableCell className="font-medium font-mono text-sm">{r.ssid ?? "—"}</TableCell>
                      <TableCell>
                        <p className="text-sm font-medium">{r.customerName}</p>
                        <p className="font-mono text-xs text-muted-foreground">{r.accountNumber}</p>
                      </TableCell>
                      <TableCell className="text-sm">
                        <p className="font-medium">{VENDOR_LABEL[r.vendor] ?? r.vendor}</p>
                        <p className="text-xs text-muted-foreground">{r.model ?? r.adapter}</p>
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          status={r.status === "unknown" ? "offline" : r.status}
                          label={r.status === "unknown" ? "Unknown" : undefined}
                          tone={r.status === "unknown" ? "neutral" : undefined}
                        />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {r.lastPasswordChangeAt ? relativeTime(r.lastPasswordChangeAt) : "Never"}
                      </TableCell>
                      <TableCell className="text-right">
                        {canManage && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setWifiTarget(r);
                              setPwd("");
                            }}
                          >
                            <KeyRound className="mr-1 h-3.5 w-3.5" /> Reset Wi-Fi
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {!routers.length && (
                    <TableRow>
                      <TableCell colSpan={6} className="p-0">
                        <EmptyState
                          icon={Router}
                          title="No CPE routers linked"
                          description="Link a customer router from their detail page, or import from a NAS after onboarding."
                        />
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            )}
          </div>
        </TabsContent>

        <TabsContent value="nas" className="mt-4">
          <SitesRoutersPanel
            routers={nasList ?? []}
            loading={loadingNas}
            canManage={canManage}
            canSetup={canSetup}
            onSetup={() => setWizard({ open: true, resume: null })}
            onResume={(nas) => setWizard({ open: true, resume: nas })}
            onTest={(id) => testNas.mutate(id)}
            testing={testNas.isPending}
          />
        </TabsContent>

        <TabsContent value="commands" className="mt-4">
          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 bg-surface-sunken text-xs font-medium">When</TableHead>
                  <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Action</TableHead>
                  <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Status</TableHead>
                  <TableHead className="h-9 bg-surface-sunken text-xs font-medium">By</TableHead>
                  <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Error</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(recentCommands ?? []).map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="text-xs text-muted-foreground num">{relativeTime(c.createdAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{c.action}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={
                          c.status === "applied"
                            ? "online"
                            : c.status === "failed"
                              ? "offline"
                              : c.status === "running" || c.status === "queued" || c.status === "queued_at_device"
                                ? "pending"
                                : "closed"
                        }
                        label={c.status.replace(/_/g, " ")}
                      />
                    </TableCell>
                    <TableCell className="text-xs">{c.requestedBy}</TableCell>
                    <TableCell className="max-w-[220px] truncate text-xs text-danger">{c.error ?? "—"}</TableCell>
                  </TableRow>
                ))}
                {!(recentCommands ?? []).length && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">
                      No recent network commands.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
      </Tabs>

      <Dialog open={!!wifiTarget} onOpenChange={(o) => !o && setWifiTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset Wi-Fi password</DialogTitle>
            <DialogDescription>
              Queues a passphrase write to <strong>{wifiTarget?.ssid ?? "CPE"}</strong> (
              {wifiTarget?.customerName}). Success only after the gateway verifies read-back.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-lg bg-warning-soft p-3 text-xs text-warning">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>Confirm customer identity first. This action is logged in the audit trail.</span>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reset-pwd">New password (8–63 printable ASCII)</Label>
              <Input
                id="reset-pwd"
                type="text"
                value={pwd}
                onChange={(e) => setPwd(e.target.value)}
                placeholder="Min 8 characters"
                maxLength={63}
              />
              {pwd && <p className="text-xs text-muted-foreground">Strength: {strength.label}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setWifiTarget(null)}>
              Cancel
            </Button>
            <Button disabled={!canSubmitWifi || wifiReset.isPending} onClick={() => wifiReset.mutate()}>
              {wifiReset.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Queuing…
                </>
              ) : (
                <>
                  <KeyRound className="h-4 w-4" /> Queue reset
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={nasOpen} onOpenChange={setNasOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add NAS device</DialogTitle>
            <DialogDescription>
              Core MikroTik (or compatible) used for PPPoE/hotspot. Password is write-only.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1.5">
              <Label>Name</Label>
              <Input
                value={nasForm.name}
                onChange={(e) => setNasForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Kileleshwa POP"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Host / tunnel IP</Label>
                <Input
                  value={nasForm.host}
                  onChange={(e) => setNasForm((f) => ({ ...f, host: e.target.value }))}
                  placeholder="10.8.0.2"
                  className="font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label>API port</Label>
                <Input
                  value={nasForm.port}
                  onChange={(e) => setNasForm((f) => ({ ...f, port: e.target.value }))}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>API username</Label>
                <Input
                  value={nasForm.apiUsername}
                  onChange={(e) => setNasForm((f) => ({ ...f, apiUsername: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>API password</Label>
                <Input
                  type="password"
                  value={nasForm.apiPassword}
                  onChange={(e) => setNasForm((f) => ({ ...f, apiPassword: e.target.value }))}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setNasOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={
                !nasForm.name.trim() ||
                !nasForm.host.trim() ||
                !nasForm.apiUsername.trim() ||
                !nasForm.apiPassword ||
                createNas.isPending
              }
              onClick={() => createNas.mutate()}
            >
              {createNas.isPending ? "Saving…" : "Add NAS"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
