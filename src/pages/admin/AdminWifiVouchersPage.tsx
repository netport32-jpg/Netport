import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CalendarPlus, Copy, Plus, Printer, Search, Send, Ticket } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Progress } from "@/components/ui/progress";
import { GenerateBatchDialog } from "@/components/admin/vouchers/GenerateBatchDialog";
import { describeValidity, PrintDialog, type PrintBranding } from "@/components/admin/vouchers/PrintDialog";
import { SellDialog } from "@/components/admin/vouchers/SellDialog";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { accessVouchersApi, resellersApi, type VoucherBatch, type VoucherLookup } from "@/lib/resale-api";
import { routerApi } from "@/lib/router-api";
import { usePermissions } from "@/hooks/use-permissions";
import { toast } from "@/hooks/use-toast";

const STATUS_TONE: Record<VoucherLookup["status"], "default" | "secondary" | "outline" | "destructive"> = {
  unused: "secondary",
  sold: "outline",
  active: "default",
  expired: "outline",
  void: "destructive",
};

/** Voucher studio (MASTER_PLAN §30.2): generate, print, sell, check and manage Wi-Fi vouchers. */
export default function AdminWifiVouchersPage() {
  const qc = useQueryClient();
  const { can } = usePermissions();
  const manage = can("access_codes.manage");
  const stats = useQuery({ queryKey: ["admin", "vouchers", "stats"], queryFn: accessVouchersApi.stats });
  const batches = useQuery({ queryKey: ["admin", "vouchers", "batches"], queryFn: () => accessVouchersApi.batches() });
  const plans = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans });
  const settings = useQuery({ queryKey: ["admin", "settings"], queryFn: adminApi.getSettings });
  const resellers = useQuery({ queryKey: ["admin", "resellers"], queryFn: resellersApi.list, enabled: can("resellers.manage") });
  const nas = useQuery({ queryKey: ["admin", "nas"], queryFn: routerApi.listNas, enabled: can("network.view") });

  const [generate, setGenerate] = useState<{ like: { batch: VoucherBatch; quantity: number } | null } | null>(null);
  const [printing, setPrinting] = useState<VoucherBatch | null>(null);
  const [selling, setSelling] = useState(false);
  const [voiding, setVoiding] = useState<VoucherBatch | null>(null);
  const [refund, setRefund] = useState(false);
  const [extending, setExtending] = useState<VoucherBatch | null>(null);
  const [extendTo, setExtendTo] = useState("");
  const [lookupCode, setLookupCode] = useState("");
  const [found, setFound] = useState<VoucherLookup | null>(null);

  const hotspotPlans = useMemo(
    () => (plans.data ?? []).filter((p) => p.kind === "hotspot" && p.isActive !== false).map((p) => ({ id: p.id, name: p.name, price: p.price })),
    [plans.data],
  );
  const routers = useMemo(() => (nas.data ?? []).filter((n) => n.role === "hotspot" || n.role === "both").map((n) => ({ id: n.id, name: n.name })), [nas.data]);
  const branding: PrintBranding = useMemo(() => {
    const s = settings.data;
    return {
      ispName: s?.appName || s?.ispName || "Wi-Fi",
      logoUrl: s?.logoUrl || null,
      color: s?.primaryColor || "#0f766e",
      supportPhone: s?.supportPhone || null,
      dnsName: "wifi.netport.local",
    };
  }, [settings.data]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["admin", "vouchers"] });
  const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });
  const loadCodes = useCallback(async (b: VoucherBatch) => {
    const r = await accessVouchersApi.codes(b.id, { markPrinted: true });
    void qc.invalidateQueries({ queryKey: ["admin", "vouchers", "batches"] });
    return r.codes;
  }, [qc]);

  const voidBatch = useMutation({
    mutationFn: (b: VoucherBatch) => accessVouchersApi.voidBatch(b.id, refund),
    onSuccess: (r) => {
      toast({ title: `${r.voided} unused voucher${r.voided === 1 ? "" : "s"} cancelled`, description: r.refunded ? `KES ${r.refunded.toLocaleString("en-KE")} returned to the reseller's wallet.` : undefined });
      setVoiding(null);
      void refresh();
    },
    onError: fail("Couldn't cancel the batch"),
  });
  const extend = useMutation({
    mutationFn: (b: VoucherBatch) => accessVouchersApi.extend(b.id, b.validity === "use_by" ? { useBy: extendTo } : { windowEnd: new Date(extendTo).toISOString() }),
    onSuccess: () => {
      toast({ title: "Expiry extended" });
      setExtending(null);
      void refresh();
    },
    onError: fail("Couldn't extend"),
  });
  const lookup = useMutation({ mutationFn: accessVouchersApi.lookup, onSuccess: setFound, onError: (e) => { setFound(null); fail("Voucher not found")(e); } });
  const voidOne = useMutation({
    mutationFn: (id: string) => accessVouchersApi.voidCode(id),
    onSuccess: () => {
      toast({ title: "Voucher cancelled", description: "Anyone using it is disconnected." });
      if (found) setFound({ ...found, status: "void" });
      void refresh();
    },
    onError: fail("Couldn't cancel"),
  });

  const list = batches.data ?? [];
  const last = list.find((b) => b.status === "active" && !b.resellerId);
  const s = stats.data;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Wi-Fi vouchers</h1>
          <p className="text-sm text-muted-foreground max-w-2xl">Printed or SMS codes for your hotspots. People type the code on the Wi-Fi login page; the time starts when they connect.</p>
        </div>
        {manage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setSelling(true)} disabled={!hotspotPlans.length}><Send className="mr-1 h-4 w-4" /> Sell one now</Button>
            {last && <Button variant="outline" onClick={() => setGenerate({ like: { batch: last, quantity: 50 } })}><Copy className="mr-1 h-4 w-4" /> 50 more like “{last.name}”</Button>}
            <Button onClick={() => setGenerate({ like: null })} disabled={!hotspotPlans.length}><Plus className="mr-1 h-4 w-4" /> Generate</Button>
          </div>
        )}
      </div>

      {!hotspotPlans.length && plans.isSuccess && (
        <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">Vouchers need a Wi-Fi hotspot package. Create one under Plans (type: Hotspot) first.</p>
      )}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Voucher totals">
        {[
          { label: "In stock", value: s ? (s.counts.unused + s.counts.sold).toLocaleString("en-KE") : null, hint: s ? `KES ${s.unredeemedValue.toLocaleString("en-KE")} at card price` : "" },
          { label: "Running now", value: s?.counts.active.toLocaleString("en-KE"), hint: "Started, not yet finished" },
          { label: "Redeemed (24 h)", value: s?.redeemed24h.toLocaleString("en-KE"), hint: s ? `${s.counts.expired.toLocaleString("en-KE")} used up overall` : "" },
          { label: "Wrong codes (24 h)", value: s?.failedAttempts24h.toLocaleString("en-KE"), hint: "Guessing gets locked out automatically", warn: (s?.failedAttempts24h ?? 0) > 100 },
        ].map((k) => (
          <div key={k.label} className="rounded-lg border bg-card p-4">
            <p className="text-sm text-muted-foreground">{k.label}</p>
            {k.value === undefined || k.value === null ? <Skeleton className="mt-1 h-7 w-20" /> : <p className={`text-2xl font-semibold tabular-nums ${k.warn ? "text-destructive" : ""}`}>{k.value}</p>}
            <p className="text-xs text-muted-foreground">{k.hint}</p>
          </div>
        ))}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Check a voucher</h2>
        <form
          className="flex max-w-md gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (lookupCode.trim().length >= 4) lookup.mutate(lookupCode.trim());
          }}
        >
          <Label htmlFor="v-lookup" className="sr-only">Voucher code</Label>
          <Input id="v-lookup" placeholder="Code a customer reads out" autoComplete="off" value={lookupCode} onChange={(e) => setLookupCode(e.target.value)} className="font-mono uppercase" />
          <Button type="submit" variant="outline" disabled={lookup.isPending}><Search className="mr-1 h-4 w-4" /> Check</Button>
        </form>
        {found && (
          <div className="max-w-md rounded-lg border bg-card p-4 text-sm space-y-1" role="status">
            <div className="flex items-center justify-between">
              <span className="font-medium">{found.planName} · #{found.serial}</span>
              <Badge variant={STATUS_TONE[found.status]}>{found.status}</Badge>
            </div>
            <p className="text-muted-foreground">Batch {found.batchName}{found.resellerName ? ` · ${found.resellerName}` : ""}</p>
            {found.soldTo && <p>Sold to {found.soldTo} {found.soldAt ? `on ${new Date(found.soldAt).toLocaleString("en-KE")}` : ""}</p>}
            {found.firstUsedAt && <p>First used {new Date(found.firstUsedAt).toLocaleString("en-KE")}{found.redeemedAt ? ` at ${found.redeemedAt}` : ""} · {found.devices} device{found.devices === 1 ? "" : "s"}</p>}
            {found.expiresAt && <p>Ends {new Date(found.expiresAt).toLocaleString("en-KE")}</p>}
            {manage && found.status !== "void" && found.status !== "expired" && (
              <Button size="sm" variant="outline" className="mt-2 text-destructive" disabled={voidOne.isPending} onClick={() => voidOne.mutate(found.id)}><Ban className="mr-1 h-4 w-4" /> Cancel this voucher</Button>
            )}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Batches</h2>
        {batches.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : batches.isError ? (
          <p className="text-destructive">Couldn't load batches: {errorMessage(batches.error)}</p>
        ) : !list.length ? (
          <EmptyState icon={Ticket} title="No vouchers yet" description="Generate a batch, print it on A4 or a receipt printer, and sell the cards at the counter or through resellers." />
        ) : (
          <div className="rounded-md border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Batch</TableHead>
                  <TableHead>Package</TableHead>
                  <TableHead className="w-40">Used</TableHead>
                  <TableHead className="text-right">Unused</TableHead>
                  <TableHead>Validity</TableHead>
                  <TableHead className="w-48" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((b) => (
                  <TableRow key={b.id} className={b.status === "void" ? "opacity-60" : undefined}>
                    <TableCell>
                      <span className="font-medium">{b.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {b.quantity} · {new Date(b.createdAt).toLocaleDateString("en-KE")}
                        {b.resellerName ? ` · ${b.resellerName}` : ""}
                        {b.printedAt ? " · printed" : ""}
                        {b.status === "void" ? " · cancelled" : ""}
                      </span>
                    </TableCell>
                    <TableCell>{b.planName}{b.faceValue != null && <span className="block text-xs text-muted-foreground">Card price KES {b.faceValue}</span>}</TableCell>
                    <TableCell>
                      <Progress value={b.redeemedPct} aria-label={`${b.redeemedPct}% used`} />
                      <span className="text-xs text-muted-foreground">{b.redeemedPct}% · {b.counts.sold} sold by SMS</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{b.counts.unused}</TableCell>
                    <TableCell className="text-sm">{describeValidity(b)}</TableCell>
                    <TableCell>
                      {manage && (
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setPrinting(b)} aria-label={`Print ${b.name}`}><Printer className="h-4 w-4" /></Button>
                          {b.validity !== "first_use" && b.status === "active" && (
                            <Button size="sm" variant="ghost" onClick={() => { setExtending(b); setExtendTo(""); }} aria-label={`Extend ${b.name}`}><CalendarPlus className="h-4 w-4" /></Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => setGenerate({ like: { batch: b, quantity: 50 } })} aria-label={`Make more like ${b.name}`}><Copy className="h-4 w-4" /></Button>
                          {b.status === "active" && b.counts.unused > 0 && (
                            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => { setVoiding(b); setRefund(!!b.wholesalePrice); }} aria-label={`Cancel ${b.name}`}><Ban className="h-4 w-4" /></Button>
                          )}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <GenerateBatchDialog
        open={!!generate}
        like={generate?.like}
        plans={hotspotPlans}
        resellers={resellers.data?.filter((r) => r.status === "active").map((r) => ({ id: r.id, name: r.name })) ?? null}
        routers={routers}
        create={accessVouchersApi.create}
        onClose={() => setGenerate(null)}
        onCreated={(b) => {
          toast({ title: `${b.quantity} vouchers ready`, description: "Print them now or any time from the list." });
          setGenerate(null);
          void refresh();
          setPrinting(b);
        }}
      />
      <PrintDialog batch={printing} loadCodes={loadCodes} branding={branding} onClose={() => setPrinting(null)} />
      <SellDialog
        open={selling}
        options={hotspotPlans.map((p) => ({ planId: p.id, label: `${p.name} · KES ${p.price}` }))}
        sell={accessVouchersApi.sell}
        onClose={() => setSelling(false)}
        onSold={() => void refresh()}
      />

      <Dialog open={!!voiding} onOpenChange={(o) => !o && setVoiding(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel unused vouchers?</DialogTitle>
            <DialogDescription>
              The {voiding?.counts.unused} unused codes in “{voiding?.name}” stop working right away. Vouchers already sold or running keep working.
            </DialogDescription>
          </DialogHeader>
          {voiding?.wholesalePrice ? (
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="void-refund">Refund {voiding.resellerName} (KES {(voiding.wholesalePrice * voiding.counts.unused).toLocaleString("en-KE")})</Label>
              <Switch id="void-refund" checked={refund} onCheckedChange={setRefund} />
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoiding(null)}>Keep them</Button>
            <Button variant="destructive" disabled={voidBatch.isPending} onClick={() => voiding && voidBatch.mutate(voiding)}>Cancel vouchers</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!extending} onOpenChange={(o) => !o && setExtending(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Extend “{extending?.name}”</DialogTitle>
            <DialogDescription>Currently: {extending ? describeValidity(extending) : ""}</DialogDescription>
          </DialogHeader>
          <Label htmlFor="ext-to">{extending?.validity === "use_by" ? "New last day" : "New end"}</Label>
          <Input id="ext-to" type={extending?.validity === "use_by" ? "date" : "datetime-local"} value={extendTo} onChange={(e) => setExtendTo(e.target.value)} />
          <DialogFooter>
            <Button disabled={!extendTo || extend.isPending} onClick={() => extending && extend.mutate(extending)}>Extend</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
