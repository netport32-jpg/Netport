import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Plus, Store } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ResellerDetail } from "@/components/admin/resellers/ResellerDetail";
import { ResellerForm } from "@/components/admin/resellers/ResellerForm";
import { GenerateBatchDialog } from "@/components/admin/vouchers/GenerateBatchDialog";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { accessVouchersApi, resellersApi, type Reseller } from "@/lib/resale-api";
import { routerApi } from "@/lib/router-api";
import { usePermissions } from "@/hooks/use-permissions";
import { toast } from "@/hooks/use-toast";

const kes = (n: number) => `KES ${n.toLocaleString("en-KE")}`;

/** Resellers (MASTER_PLAN §5.5): who sells your Wi-Fi, what they hold, and what is owed. */
export default function AdminResellersPage() {
  const qc = useQueryClient();
  const { can } = usePermissions();
  const manage = can("resellers.manage");
  const report = useQuery({ queryKey: ["admin", "resellers", "report"], queryFn: resellersApi.report });
  const list = useQuery({ queryKey: ["admin", "resellers"], queryFn: resellersApi.list });
  const sites = useQuery({ queryKey: ["admin", "sites"], queryFn: routerApi.listSites, enabled: can("network.view") });
  const plans = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans, enabled: manage });

  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<{ editing: Reseller | null } | null>(null);
  const [password, setPassword] = useState<{ name: string; password: string } | null>(null);
  const [stockFor, setStockFor] = useState<{ id: string; name: string } | null>(null);

  const hotspotPlans = useMemo(
    () => (plans.data ?? []).filter((p) => p.kind === "hotspot" && p.isActive !== false).map((p) => ({ id: p.id, name: p.name, price: p.price })),
    [plans.data],
  );
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin", "resellers"] });
  const t = report.data?.totals;
  const rows = list.data ?? [];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Resellers</h1>
          <p className="text-sm text-muted-foreground max-w-2xl">
            Shops and agents who sell your Wi-Fi vouchers. They top up a wallet by M-Pesa, buy vouchers at their price and sell them by SMS or as printed cards from their phone.
          </p>
        </div>
        {manage && <Button onClick={() => setForm({ editing: null })}><Plus className="mr-1 h-4 w-4" /> Add reseller</Button>}
      </div>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Reseller totals">
        {[
          { label: "Their stock", value: t?.stock.toLocaleString("en-KE"), hint: t ? `${t.active} of ${t.resellers} resellers active` : "" },
          { label: "Sold (30 days)", value: t?.sold30d.toLocaleString("en-KE"), hint: "By SMS from their phones" },
          { label: "Service you owe", value: t ? kes(t.voucherLiability) : undefined, hint: "Paid vouchers not used yet" },
          { label: "Wallets", value: t ? kes(t.walletsHeld) : undefined, hint: t?.owedByResellers ? `${kes(t.owedByResellers)} owed to you on credit` : "Prepaid balances you hold" },
        ].map((k) => (
          <div key={k.label} className="rounded-lg border bg-card p-4">
            <p className="text-sm text-muted-foreground">{k.label}</p>
            {k.value === undefined ? <Skeleton className="mt-1 h-7 w-24" /> : <p className="text-2xl font-semibold tabular-nums">{k.value}</p>}
            <p className="text-xs text-muted-foreground">{k.hint}</p>
          </div>
        ))}
      </section>
      {t && t.wrongSiteRedemptions > 0 && (
        <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          {t.wrongSiteRedemptions} reseller voucher{t.wrongSiteRedemptions === 1 ? " was" : "s were"} used outside the reseller's own sites. Open a reseller to see whose.
        </p>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">All resellers</h2>
        {list.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : list.isError ? (
          <p className="text-destructive">Couldn't load resellers: {errorMessage(list.error)}</p>
        ) : !rows.length ? (
          <EmptyState icon={Store} title="No resellers yet" description="Add a shop or agent. They get an SMS with a password and can start selling from their phone." />
        ) : (
          <div className="rounded-md border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Reseller</TableHead>
                  <TableHead className="text-right">Wallet</TableHead>
                  <TableHead className="text-right">Stock</TableHead>
                  <TableHead className="text-right">Sold 30 d</TableHead>
                  <TableHead className="text-right">Used 30 d</TableHead>
                  <TableHead className="text-right">Owed service</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpen(r.id)}>
                    <TableCell>
                      <button type="button" className="text-left font-medium hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(r.id); }}>{r.name}</button>
                      <span className="block text-xs text-muted-foreground">
                        {r.accountRef} · {r.model === "wholesale" ? `prepaid, ${r.discountPct}% off` : "consignment"}
                        {r.lastLoginAt ? "" : " · never signed in"}
                      </span>
                      {r.status === "suspended" && <Badge variant="destructive" className="mt-1">Paused</Badge>}
                    </TableCell>
                    <TableCell className={`text-right tabular-nums ${r.balance < 0 ? "text-destructive" : ""}`}>{r.balance.toLocaleString("en-KE")}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.stock}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.sold30d}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.redeemed30d}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.liability.toLocaleString("en-KE")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {report.data && report.data.bySite.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Where reseller vouchers are used (30 days)</h2>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {report.data.bySite.map((s) => (
              <li key={s.siteId ?? "none"} className="flex justify-between rounded-md border px-3 py-2 text-sm">
                <span>{s.siteName}</span>
                <span className="tabular-nums font-medium">{s.redeemed}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ResellerDetail
        id={open}
        canManage={manage}
        onClose={() => setOpen(null)}
        onEdit={(r) => setForm({ editing: r })}
        onGiveStock={(r) => setStockFor({ id: r.id, name: r.name })}
        onPassword={(name, pw) => setPassword({ name, password: pw })}
      />
      <ResellerForm
        open={!!form}
        editing={form?.editing ?? null}
        sites={sites.data ?? []}
        onClose={() => setForm(null)}
        save={async (b) => {
          if (form?.editing) {
            await resellersApi.update(form.editing.id, b);
            toast({ title: "Reseller saved" });
          } else {
            const created = await resellersApi.create(b);
            setPassword({ name: created.name, password: created.temporaryPassword });
          }
          setForm(null);
          void refresh();
        }}
      />
      <GenerateBatchDialog
        open={!!stockFor}
        forReseller={stockFor}
        plans={hotspotPlans}
        resellers={null}
        routers={null}
        create={accessVouchersApi.create}
        onClose={() => setStockFor(null)}
        onCreated={(b) => {
          toast({ title: `${b.quantity} vouchers given to ${stockFor?.name}`, description: b.wholesalePrice ? `${kes(b.wholesalePrice * b.quantity)} taken from their wallet.` : "On consignment: they pay as they sell." });
          setStockFor(null);
          void refresh();
          void qc.invalidateQueries({ queryKey: ["admin", "vouchers"] });
        }}
      />

      <Dialog open={!!password} onOpenChange={(o) => !o && setPassword(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{password?.name}'s password</DialogTitle>
            <DialogDescription>We also sent it by SMS. It works once: they choose their own at first sign-in. It won't be shown again.</DialogDescription>
          </DialogHeader>
          <p className="rounded-md bg-muted p-3 text-center font-mono text-xl tracking-wider" aria-live="polite">{password?.password}</p>
          <p className="text-sm text-muted-foreground">Sign-in page: <span className="font-mono">{window.location.origin}/reseller</span></p>
          <DialogFooter>
            <Button variant="outline" onClick={() => password && void navigator.clipboard?.writeText(password.password)}><Copy className="mr-1 h-4 w-4" /> Copy</Button>
            <Button onClick={() => setPassword(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
