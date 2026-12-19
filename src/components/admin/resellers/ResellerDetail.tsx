import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Package, Pause, Pencil, Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { errorMessage, newIdempotencyKey } from "@/lib/api";
import { LEDGER_LABEL, resellersApi, type ResellerDetail as Detail } from "@/lib/resale-api";
import { toast } from "@/hooks/use-toast";

type EntryKind = "topup" | "payout" | "adjustment";
const ENTRY_HELP: Record<EntryKind, string> = {
  topup: "Cash or a payment you received outside M-Pesa. (Paybill top-ups to their R- account are added automatically.)",
  payout: "Money you paid back to them.",
  adjustment: "A correction. Use a minus sign to take money off.",
};

const kes = (n: number) => `KES ${n.toLocaleString("en-KE")}`;

/** One reseller: wallet, prices, ledger, and account actions. */
export function ResellerDetail({
  id,
  canManage,
  onClose,
  onEdit,
  onGiveStock,
  onPassword,
}: {
  id: string | null;
  canManage: boolean;
  onClose: () => void;
  onEdit: (r: Detail) => void;
  onGiveStock: (r: Detail) => void;
  onPassword: (name: string, password: string) => void;
}) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ["admin", "resellers", id], queryFn: () => resellersApi.get(id!), enabled: !!id });
  const ledger = useQuery({ queryKey: ["admin", "resellers", id, "ledger"], queryFn: () => resellersApi.ledger(id!), enabled: !!id });
  const [kind, setKind] = useState<EntryKind>("topup");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [prices, setPrices] = useState<Record<string, string>>({});
  const entryKey = useRef(newIdempotencyKey());

  const r = detail.data;
  useEffect(() => {
    if (r) setPrices(Object.fromEntries(r.catalog.map((c) => [c.planId, String(c.unitPrice)])));
  }, [r]);
  useEffect(() => {
    setAmount("");
    setNote("");
    entryKey.current = newIdempotencyKey();
  }, [id]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["admin", "resellers"] });
  const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });

  const entry = useMutation({
    mutationFn: () => {
      const n = Number(amount);
      return resellersApi.entry(id!, { kind, amount: kind === "adjustment" ? n : Math.abs(n), ...(note.trim() ? { note: note.trim() } : {}), idempotencyKey: entryKey.current });
    },
    onSuccess: (res) => {
      toast({ title: "Wallet updated", description: `Balance now ${kes(res.balance)}.` });
      setAmount("");
      setNote("");
      entryKey.current = newIdempotencyKey();
      void refresh();
    },
    onError: fail("Couldn't update the wallet"),
  });
  const savePrices = useMutation({
    mutationFn: () => {
      const changes = r!.catalog
        .map((c) => ({ planId: c.planId, raw: prices[c.planId]?.trim() ?? "", current: c.unitPrice }))
        .filter((c) => c.raw !== String(c.current))
        .map((c) => ({ planId: c.planId, price: c.raw === "" ? null : Number(c.raw) }));
      return resellersApi.prices(id!, changes);
    },
    onSuccess: () => {
      toast({ title: "Prices saved" });
      void refresh();
    },
    onError: fail("Couldn't save prices"),
  });
  const status = useMutation({
    mutationFn: (s: "active" | "suspended") => resellersApi.update(id!, { status: s }),
    onSuccess: (x) => {
      toast({ title: x.status === "active" ? "Reseller can sell again" : "Reseller paused", description: x.status === "suspended" ? "They are signed out and can't buy or sell." : undefined });
      void refresh();
    },
    onError: fail("Couldn't change status"),
  });
  const reset = useMutation({
    mutationFn: () => resellersApi.resetPassword(id!),
    onSuccess: (x) => onPassword(r!.name, x.temporaryPassword),
    onError: fail("Couldn't reset the password"),
  });

  const amountN = Number(amount);
  const amountOk = amount.trim() !== "" && Number.isInteger(amountN) && amountN !== 0 && (kind === "adjustment" || amountN > 0);
  const priceProblem = r?.catalog.some((c) => {
    const v = prices[c.planId]?.trim() ?? "";
    return v !== "" && (!/^\d+$/.test(v) || Number(v) > c.price);
  });
  const pricesDirty = r?.catalog.some((c) => (prices[c.planId]?.trim() ?? "") !== String(c.unitPrice));

  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
        {!r ? (
          <div className="space-y-3 pt-6">
            <SheetHeader className="sr-only">
              <SheetTitle>Reseller</SheetTitle>
              <SheetDescription>Loading</SheetDescription>
            </SheetHeader>
            {detail.isError ? <p className="text-destructive">{errorMessage(detail.error)}</p> : <><Skeleton className="h-8 w-48" /><Skeleton className="h-40 w-full" /></>}
          </div>
        ) : (
          <div className="space-y-6">
            <SheetHeader>
              <SheetTitle className="flex items-center gap-2">
                {r.name}
                {r.status === "suspended" && <Badge variant="destructive">Paused</Badge>}
              </SheetTitle>
              <SheetDescription>
                {r.phone} · Paybill account <span className="font-mono font-medium">{r.accountRef}</span> · {r.model === "wholesale" ? `prepaid, ${r.discountPct}% off` : "consignment"}
              </SheetDescription>
            </SheetHeader>

            <dl className="grid grid-cols-3 gap-3 text-sm">
              <div className="rounded-md border p-3"><dt className="text-muted-foreground">Wallet</dt><dd className={`text-lg font-semibold tabular-nums ${r.balance < 0 ? "text-destructive" : ""}`}>{kes(r.balance)}</dd></div>
              <div className="rounded-md border p-3"><dt className="text-muted-foreground">Stock</dt><dd className="text-lg font-semibold tabular-nums">{r.stock}</dd></div>
              <div className="rounded-md border p-3"><dt className="text-muted-foreground">Sold (30 d)</dt><dd className="text-lg font-semibold tabular-nums">{r.sold30d}</dd></div>
              <div className="col-span-3 text-xs text-muted-foreground">
                Service still owed on their paid vouchers: {kes(r.liability)}
                {r.creditLimit > 0 ? ` · may go down to −${kes(r.creditLimit)}` : ""}
                {r.wrongSiteRedemptions > 0 ? ` · ${r.wrongSiteRedemptions} used outside their sites` : ""}
              </div>
            </dl>

            {canManage && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => onGiveStock(r)} disabled={r.status !== "active"}><Package className="mr-1 h-4 w-4" /> Give vouchers</Button>
                <Button size="sm" variant="outline" onClick={() => onEdit(r)}><Pencil className="mr-1 h-4 w-4" /> Edit</Button>
                <Button size="sm" variant="outline" onClick={() => reset.mutate()} disabled={reset.isPending}><KeyRound className="mr-1 h-4 w-4" /> New password</Button>
                {r.status === "active" ? (
                  <Button size="sm" variant="outline" className="text-destructive" onClick={() => status.mutate("suspended")} disabled={status.isPending}><Pause className="mr-1 h-4 w-4" /> Pause</Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => status.mutate("active")} disabled={status.isPending}><Play className="mr-1 h-4 w-4" /> Resume</Button>
                )}
              </div>
            )}

            {canManage && (
              <section className="space-y-3">
                <h3 className="font-semibold">Record money</h3>
                <form
                  className="grid gap-3 sm:grid-cols-[9rem_8rem_1fr_auto] items-end"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (amountOk) entry.mutate();
                  }}
                >
                  <div className="space-y-1.5">
                    <Label htmlFor="re-kind">Type</Label>
                    <Select value={kind} onValueChange={(v) => { setKind(v as EntryKind); entryKey.current = newIdempotencyKey(); }}>
                      <SelectTrigger id="re-kind"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="topup">Top-up</SelectItem>
                        <SelectItem value="payout">Payout</SelectItem>
                        <SelectItem value="adjustment">Adjustment</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="re-amt">KES</Label>
                    <Input id="re-amt" inputMode="numeric" value={amount} onChange={(e) => { setAmount(e.target.value.replace(kind === "adjustment" ? /[^\d-]/g : /\D/g, "")); entryKey.current = newIdempotencyKey(); }} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="re-note">Note</Label>
                    <Input id="re-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
                  </div>
                  <Button type="submit" disabled={!amountOk || entry.isPending}>Save</Button>
                </form>
                <p className="text-xs text-muted-foreground">{ENTRY_HELP[kind]}</p>
              </section>
            )}

            <section className="space-y-3">
              <h3 className="font-semibold">What they pay per voucher</h3>
              {r.catalog.length === 0 ? (
                <p className="text-sm text-muted-foreground">No packages are offered to resellers. Under Plans, turn on “Agents” under “Sold in” for a hotspot package.</p>
              ) : (
                <>
                  <Table>
                    <TableHeader><TableRow><TableHead>Package</TableHead><TableHead className="text-right">Retail</TableHead><TableHead className="w-32 text-right">Their price</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {r.catalog.map((c) => (
                        <TableRow key={c.planId}>
                          <TableCell>{c.name}</TableCell>
                          <TableCell className="text-right tabular-nums">{c.price}</TableCell>
                          <TableCell className="text-right">
                            {canManage ? (
                              <Input
                                aria-label={`${r.name}'s price for ${c.name}`}
                                className="h-8 text-right"
                                inputMode="numeric"
                                placeholder={String(Math.round((c.price * (100 - r.discountPct)) / 100))}
                                value={prices[c.planId] ?? ""}
                                onChange={(e) => setPrices({ ...prices, [c.planId]: e.target.value.replace(/\D/g, "") })}
                              />
                            ) : (
                              <span className="tabular-nums">{c.unitPrice}</span>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {canManage && (
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-xs text-muted-foreground">{priceProblem ? <span className="text-destructive">A reseller price can't be above retail.</span> : "Clear a price to go back to the discount."}</p>
                      <Button size="sm" variant="outline" disabled={!pricesDirty || priceProblem || savePrices.isPending} onClick={() => savePrices.mutate()}>Save prices</Button>
                    </div>
                  )}
                </>
              )}
            </section>

            <section className="space-y-3">
              <h3 className="font-semibold">Wallet history</h3>
              {ledger.isLoading ? (
                <Skeleton className="h-24 w-full" />
              ) : !ledger.data?.length ? (
                <p className="text-sm text-muted-foreground">Nothing yet. They can top up by M-Pesa paybill, account {r.accountRef}.</p>
              ) : (
                <Table>
                  <TableBody>
                    {ledger.data.map((e) => (
                      <TableRow key={e.id}>
                        <TableCell className="text-sm">
                          {LEDGER_LABEL[e.kind]}
                          <span className="block text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleString("en-KE")}{e.note ? ` · ${e.note}` : ""}</span>
                        </TableCell>
                        <TableCell className={`text-right tabular-nums ${e.amount < 0 ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{e.amount > 0 ? "+" : ""}{e.amount.toLocaleString("en-KE")}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
