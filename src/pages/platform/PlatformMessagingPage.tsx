import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, Plus, Minus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { platformApi } from "@/lib/platform-api";
import { errorMessage } from "@/lib/api";
import { kesText } from "@/lib/messages-api";
import { toast } from "@/hooks/use-toast";
import { ResaleProfitCard, SmsProvidersCard, SmsStockCard } from "@/components/platform/ResaleSection";

export default function PlatformMessagingPage() {
  const qc = useQueryClient();
  const { data: tenants, isLoading } = useQuery({
    queryKey: ["platform", "tenants"],
    queryFn: () => platformApi.listTenants({}),
  });
  const [tenantId, setTenantId] = useState("");
  const [kes, setKes] = useState("500");
  const [note, setNote] = useState("");
  const [price, setPrice] = useState("0.6");
  const [threshold, setThreshold] = useState("60");

  const { data: bal, isFetching: balLoading } = useQuery({
    queryKey: ["platform", "messaging", tenantId],
    queryFn: () => platformApi.getTenantMessaging(tenantId),
    enabled: !!tenantId,
  });

  const { data: usage } = useQuery({
    queryKey: ["platform", "messaging-usage"],
    queryFn: () => platformApi.messagingUsage(),
  });

  const credit = useMutation({
    mutationFn: () =>
      platformApi.creditTenantMessaging(tenantId, {
        amountKes: Number(kes),
        note: note.trim() || undefined,
      }),
    onSuccess: (r) => {
      toast({ title: "Money added", description: `Balance now ${kesText(r.balanceKes)}` });
      qc.invalidateQueries({ queryKey: ["platform", "messaging", tenantId] });
      qc.invalidateQueries({ queryKey: ["platform", "messaging-usage"] });
    },
    onError: (e) => toast({ title: "Nothing was added", description: errorMessage(e), variant: "destructive" }),
  });

  const debit = useMutation({
    mutationFn: () =>
      platformApi.debitTenantMessaging(tenantId, {
        amountKes: Number(kes),
        note: note.trim() || "Platform adjustment",
      }),
    onSuccess: (r) => {
      toast({ title: "Money taken back", description: `Balance now ${kesText(r.balanceKes)}` });
      qc.invalidateQueries({ queryKey: ["platform", "messaging", tenantId] });
    },
    onError: (e) => toast({ title: "Nothing was taken", description: errorMessage(e), variant: "destructive" }),
  });

  const pricing = useMutation({
    mutationFn: () =>
      platformApi.setTenantMessagingPricing(tenantId, {
        priceKes: Number(price),
        lowBalanceKes: Number(threshold),
      }),
    onSuccess: () => {
      toast({ title: "Pricing updated" });
      qc.invalidateQueries({ queryKey: ["platform", "messaging", tenantId] });
    },
    onError: (e) => toast({ title: "Update failed", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">SMS and credits</h1>
        <p className="text-sm text-muted-foreground">
          ISPs buy SMS and assistant credit themselves (M-Pesa, card or bank) and it is added automatically. Here: the providers you buy from, your profit, and manual adjustments.
        </p>
      </header>

      <ResaleProfitCard />
      <SmsStockCard />
      <SmsProvidersCard />

      <article className="rounded-2xl border border-border/60 bg-card p-5">
        <div className="mb-4 flex items-center gap-2">
          <MessageSquare className="h-5 w-5 text-primary" />
          <h2 className="font-display text-lg font-bold">An ISP's message balance</h2>
        </div>

        {isLoading ? (
          <Skeleton className="h-10 w-full" />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="wallet-isp">ISP</Label>
              <Select
                value={tenantId || undefined}
                onValueChange={setTenantId}
              >
                <SelectTrigger id="wallet-isp">
                  <SelectValue placeholder="Select ISP" />
                </SelectTrigger>
                <SelectContent>
                  {(tenants ?? []).map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name} ({t.slug})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {tenantId && (
              <div className="md:col-span-2 rounded-lg border border-border bg-surface-sunken p-3 text-sm">
                {balLoading && !bal ? (
                  <Skeleton className="h-6 w-48" />
                ) : (
                  <p>
                    Balance: <span className="font-semibold tabular-nums">{kesText(bal?.balanceKes ?? 0)}</span>, about {(bal?.messagesLeft ?? 0).toLocaleString("en-KE")} SMS at {kesText(bal?.priceKes ?? 0)} each. Warning below {kesText(bal?.lowBalanceKes ?? 0)}{bal?.lowBalance ? ": low now" : ""}.
                  </p>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="wallet-kes">Amount (KES)</Label>
              <Input id="wallet-kes" type="number" min={0.01} step="0.01" value={kes} onChange={(e) => setKes(e.target.value)} />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="wallet-note">Note</Label>
              <Input id="wallet-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="M-Pesa receipt / reason" />
            </div>
            <div className="flex flex-wrap gap-2 md:col-span-2">
              <Button
                disabled={!tenantId || credit.isPending || !(Number(kes) > 0)}
                onClick={() => credit.mutate()}
              >
                <Plus className="mr-1 h-4 w-4" /> Add money
              </Button>
              <Button
                variant="outline"
                disabled={!tenantId || debit.isPending || !(Number(kes) > 0)}
                onClick={() => debit.mutate()}
              >
                <Minus className="mr-1 h-4 w-4" /> Take money back
              </Button>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="wallet-price">Price of one SMS (KES)</Label>
              <Input id="wallet-price" type="number" min={0.05} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wallet-low">Warn below (KES)</Label>
              <Input id="wallet-low" type="number" min={0} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
            </div>
            <div className="md:col-span-2">
              <Button variant="secondary" disabled={!tenantId || pricing.isPending} onClick={() => pricing.mutate()}>
                Save pricing
              </Button>
            </div>
          </div>
        )}
      </article>

      <article className="rounded-2xl border border-border/60 bg-card p-5">
        <h2 className="mb-3 font-display text-lg font-bold">What ISPs used</h2>
        <div className="space-y-2 text-sm">
          {(usage ?? []).length === 0 && <p className="text-muted-foreground">Nothing used yet.</p>}
          {(usage ?? []).map((u) => {
            const t = tenants?.find((x) => x.id === u.tenantId);
            return (
              <div key={u.tenantId} className="flex justify-between rounded-lg border border-border px-3 py-2">
                <span>{t?.name ?? u.tenantId}</span>
                <span className="tabular-nums text-muted-foreground">
                  {u.segments.toLocaleString("en-KE")} SMS · {kesText(u.kesAmount)}
                </span>
              </div>
            );
          })}
        </div>
      </article>
    </div>
  );
}
