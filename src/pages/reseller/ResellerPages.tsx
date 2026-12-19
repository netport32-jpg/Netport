/**
 * The reseller app's screens (MASTER_PLAN §5.5): home, buy, stock (print), activity.
 * Every money action carries an idempotency key, so a retry on a flaky connection never
 * charges or sells twice.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Printer, Send, ShoppingCart } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PrintDialog, type PrintBranding } from "@/components/admin/vouchers/PrintDialog";
import { SellDialog } from "@/components/admin/vouchers/SellDialog";
import { errorMessage, newIdempotencyKey } from "@/lib/api";
import { validityLabel } from "@/lib/packages";
import { LEDGER_LABEL, resellerAppApi, type CatalogItem, type VoucherBatch, type VoucherStatus } from "@/lib/resale-api";
import { useBranding } from "@/hooks/use-branding";
import { toast } from "@/hooks/use-toast";
import { useResellerMe } from "./ResellerLayout";

const STATUS_LABEL: Record<VoucherStatus, string> = { unused: "unused", sold: "not used yet", active: "in use", expired: "used up", void: "cancelled" };
const kes = (n: number) => `KES ${n.toLocaleString("en-KE")}`;
const itemLabel = (c: CatalogItem) => `${c.name} · ${validityLabel({ unit: c.validityUnit, value: c.validityValue })}`;

export function ResellerHomePage() {
  const qc = useQueryClient();
  const me = useResellerMe().data!;
  const [selling, setSelling] = useState(false);
  const p = me.profile;
  const options = me.catalog.map((c) => ({ planId: c.planId, label: `${itemLabel(c)} · sells for ${kes(c.price)}` }));
  const totalStock = me.stockByPlan.reduce((a, s) => a + s.stock, 0);
  const canSell = p.status === "active" && (p.model === "commission" ? me.catalog.length > 0 : totalStock > 0 || me.catalog.length > 0);

  return (
    <div className="space-y-5">
      <section className="rounded-xl bg-primary p-5 text-primary-foreground shadow-sm">
        <p className="text-sm opacity-90">{p.model === "wholesale" ? "Wallet balance" : "You owe for sales"}</p>
        <p className="text-3xl font-bold tabular-nums">{p.model === "wholesale" ? kes(p.balance) : kes(Math.max(0, -p.balance))}</p>
        <p className="mt-1 text-sm opacity-90">Sold today: {me.soldToday} · In stock: {totalStock}</p>
        <Button size="lg" variant="secondary" className="mt-4 w-full" disabled={!canSell} onClick={() => setSelling(true)}>
          <Send className="mr-2 h-5 w-5" /> Sell by SMS
        </Button>
      </section>

      {p.status !== "active" && <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">Your account is paused. Contact your provider.</p>}

      <section className="space-y-2">
        <h2 className="font-semibold">Your stock</h2>
        {me.stockByPlan.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No vouchers yet.{" "}
            {p.model === "wholesale" ? <Link to="/reseller/buy" className="text-primary underline">Buy some</Link> : "Selling by SMS still works: a voucher is made for each sale."}
          </p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card">
            {me.stockByPlan.map((s) => (
              <li key={s.planId} className="flex items-center justify-between px-4 py-3 text-sm">
                <span>{s.planName}</span>
                <span className={`font-semibold tabular-nums ${s.stock < 5 ? "text-amber-600" : ""}`}>{s.stock}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {p.model === "wholesale" && (
        <section className="rounded-lg border bg-card p-4 text-sm space-y-1">
          <h2 className="font-semibold">Top up your wallet</h2>
          <p className="text-muted-foreground">
            Pay by M-Pesa to your provider's Paybill with account number <span className="font-mono font-semibold text-foreground">{p.accountRef}</span>. It shows here within a minute.
          </p>
          {p.creditLimit > 0 && <p className="text-muted-foreground">You may go down to −{kes(p.creditLimit)} on credit.</p>}
        </section>
      )}

      <SellDialog
        open={selling}
        options={options}
        sell={resellerAppApi.sell}
        onClose={() => setSelling(false)}
        onSold={() => void qc.invalidateQueries({ queryKey: ["reseller"] })}
      />
    </div>
  );
}

export function ResellerBuyPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useResellerMe().data!;
  const [planId, setPlanId] = useState<string | null>(me.catalog[0]?.planId ?? null);
  const [qty, setQty] = useState("20");
  const [face, setFace] = useState("");
  const key = useRef(newIdempotencyKey());
  const item = me.catalog.find((c) => c.planId === planId);
  const n = Number(qty);
  const total = item ? item.unitPrice * (Number.isInteger(n) ? n : 0) : 0;
  const after = me.profile.balance - total;
  const valid = !!item && Number.isInteger(n) && n >= 1 && n <= 1000 && after >= -me.profile.creditLimit;
  const reset = () => (key.current = newIdempotencyKey());

  const buy = useMutation({
    mutationFn: () => resellerAppApi.buy({ planId: planId!, quantity: n, ...(face ? { faceValue: Number(face) } : {}), idempotencyKey: key.current }),
    onSuccess: (r) => {
      toast({ title: `${r.batch.quantity} vouchers bought`, description: `Balance ${kes(r.balance)}.` });
      reset();
      void qc.invalidateQueries({ queryKey: ["reseller"] });
      navigate("/reseller/stock", { state: { print: r.batch.id } });
    },
    onError: (e) => toast({ title: "Couldn't buy", description: errorMessage(e), variant: "destructive" }),
  });

  if (me.profile.model !== "wholesale") {
    return <p className="text-sm text-muted-foreground">Your provider gives you stock directly. Sell by SMS from Home, or ask them for printed cards.</p>;
  }
  if (!me.catalog.length) return <p className="text-sm text-muted-foreground">No packages are on sale to resellers right now.</p>;

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) buy.mutate();
      }}
    >
      <h1 className="text-xl font-semibold">Buy vouchers</h1>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Package</legend>
        {me.catalog.map((c) => (
          <label key={c.planId} className={`flex cursor-pointer items-center justify-between rounded-lg border bg-card p-3 ${planId === c.planId ? "border-primary ring-1 ring-primary" : ""}`}>
            <span className="flex items-center gap-3">
              <input type="radio" name="plan" className="accent-[hsl(var(--primary))]" checked={planId === c.planId} onChange={() => { setPlanId(c.planId); reset(); }} />
              <span>
                <span className="font-medium">{c.name}</span>
                <span className="block text-xs text-muted-foreground">{validityLabel({ unit: c.validityUnit, value: c.validityValue })} · {c.speedMbps} Mbps · sells for {kes(c.price)}</span>
              </span>
            </span>
            <span className="text-right">
              <span className="font-semibold tabular-nums">{kes(c.unitPrice)}</span>
              <span className="block text-xs text-emerald-700 dark:text-emerald-400">you keep {kes(c.price - c.unitPrice)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="rb-qty">How many</Label>
          <Input id="rb-qty" inputMode="numeric" value={qty} onChange={(e) => { setQty(e.target.value.replace(/\D/g, "")); reset(); }} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rb-face">Price on cards (optional)</Label>
          <Input id="rb-face" inputMode="numeric" placeholder={item ? String(item.price) : ""} value={face} onChange={(e) => { setFace(e.target.value.replace(/\D/g, "")); reset(); }} />
        </div>
      </div>
      <div className="rounded-lg border bg-card p-4 text-sm space-y-1">
        <div className="flex justify-between"><span>Total</span><span className="font-semibold tabular-nums">{kes(total)}</span></div>
        <div className="flex justify-between text-muted-foreground"><span>Balance after</span><span className={`tabular-nums ${after < 0 ? "text-destructive" : ""}`}>{kes(after)}</span></div>
        {after < -me.profile.creditLimit && <p className="text-destructive" role="alert">Not enough in your wallet. Top up with Paybill account {me.profile.accountRef}.</p>}
        {n > 1000 && <p className="text-destructive" role="alert">Up to 1,000 at a time.</p>}
      </div>
      <Button type="submit" size="lg" className="w-full" disabled={!valid || buy.isPending}>
        <ShoppingCart className="mr-2 h-5 w-5" /> {buy.isPending ? "Buying…" : `Buy ${Number.isInteger(n) ? n : 0} for ${kes(total)}`}
      </Button>
    </form>
  );
}

export function ResellerStockPage() {
  const batches = useQuery({ queryKey: ["reseller", "batches"], queryFn: resellerAppApi.batches });
  const { branding: b } = useBranding();
  const me = useResellerMe().data!;
  const [printing, setPrinting] = useState<VoucherBatch | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  // Straight from a purchase: open the print designer for the new batch, once.
  const justBought = (location.state as { print?: string } | null)?.print;
  useEffect(() => {
    const fresh = justBought && batches.data?.find((x) => x.id === justBought);
    if (fresh) {
      setPrinting(fresh);
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [justBought, batches.data, navigate, location.pathname]);
  const branding: PrintBranding = useMemo(
    () => ({ ispName: b?.appName || "Wi-Fi", logoUrl: b?.logoUrl || null, color: b?.primaryColor || "#0f766e", supportPhone: me.profile.phone, dnsName: "wifi.netport.local" }),
    [b, me.profile.phone],
  );
  const loadCodes = useCallback(async (batch: VoucherBatch) => (await resellerAppApi.codes(batch.id)).codes, []);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Your vouchers</h1>
      {batches.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : batches.isError ? (
        <p className="text-destructive">{errorMessage(batches.error)}</p>
      ) : !batches.data?.length ? (
        <p className="text-sm text-muted-foreground">Nothing here yet.</p>
      ) : (
        <ul className="space-y-2">
          {batches.data.map((x) => (
            <li key={x.id} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-3">
              <div className="min-w-0">
                <p className="truncate font-medium">{x.name}</p>
                <p className="text-xs text-muted-foreground">
                  {x.counts.unused} unused of {x.quantity} · {new Date(x.createdAt).toLocaleDateString("en-KE")}
                  {x.status === "void" && " · cancelled"}
                </p>
              </div>
              {x.status === "active" && x.counts.unused > 0 && (
                <Button size="sm" variant="outline" onClick={() => setPrinting(x)}><Printer className="mr-1 h-4 w-4" /> Print</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <PrintDialog batch={printing} loadCodes={loadCodes} branding={branding} onClose={() => setPrinting(null)} />
    </div>
  );
}

export function ResellerActivityPage() {
  const sales = useQuery({ queryKey: ["reseller", "sales"], queryFn: resellerAppApi.sales });
  const ledger = useQuery({ queryKey: ["reseller", "ledger"], queryFn: resellerAppApi.ledger });

  return (
    <Tabs defaultValue="sales" className="space-y-4">
      <TabsList className="grid w-full grid-cols-2">
        <TabsTrigger value="sales">Sales</TabsTrigger>
        <TabsTrigger value="wallet">Wallet</TabsTrigger>
      </TabsList>
      <TabsContent value="sales">
        {sales.isLoading ? <Skeleton className="h-32 w-full" /> : !sales.data?.length ? (
          <p className="text-sm text-muted-foreground">No SMS sales yet.</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card">
            {sales.data.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div>
                  <p className="font-medium">{s.planName} · …{s.last3}</p>
                  <p className="text-xs text-muted-foreground">{s.soldTo} · {s.soldAt ? new Date(s.soldAt).toLocaleString("en-KE") : ""}</p>
                </div>
                <Badge variant={s.status === "active" ? "default" : "outline"}>{STATUS_LABEL[s.status]}</Badge>
              </li>
            ))}
          </ul>
        )}
      </TabsContent>
      <TabsContent value="wallet">
        {ledger.isLoading ? <Skeleton className="h-32 w-full" /> : !ledger.data?.length ? (
          <p className="text-sm text-muted-foreground">No wallet activity yet.</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card">
            {ledger.data.map((e) => (
              <li key={e.id} className="flex items-center justify-between px-4 py-3 text-sm">
                <div>
                  <p>{LEDGER_LABEL[e.kind]}</p>
                  <p className="text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleString("en-KE")}{e.note ? ` · ${e.note}` : ""}</p>
                </div>
                <span className={`tabular-nums font-medium ${e.amount < 0 ? "" : "text-emerald-700 dark:text-emerald-400"}`}>{e.amount > 0 ? "+" : ""}{e.amount.toLocaleString("en-KE")}</span>
              </li>
            ))}
          </ul>
        )}
      </TabsContent>
    </Tabs>
  );
}
