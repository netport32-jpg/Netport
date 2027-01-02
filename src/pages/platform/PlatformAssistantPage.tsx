import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Loader2 } from "lucide-react";
import { AiSwitchCard } from "@/components/platform/AiSwitchCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage } from "@/lib/api";
import { formatCurrency } from "@/lib/format";
import { platformApi } from "@/lib/platform-api";
import { creditsToKes, platformAssistantApi } from "@/lib/s9-api";
import { toast } from "@/hooks/use-toast";

const KEY = ["platform", "assistant-usage"];

/** AI spend per ISP this month, and manual top-ups of assistant credit (§9.4, §19.2). */
export default function PlatformAssistantPage() {
  const qc = useQueryClient();
  const tenants = useQuery({ queryKey: ["platform", "tenants"], queryFn: () => platformApi.listTenants({}) });
  const usage = useQuery({ queryKey: KEY, queryFn: platformAssistantApi.usage });
  const [tenantId, setTenantId] = useState("");
  const [kes, setKes] = useState("500");
  const [note, setNote] = useState("");

  const credits = Math.round(Number(kes) * 100);
  const valid = !!tenantId && Number.isFinite(credits) && credits !== 0;
  const credit = useMutation({
    mutationFn: () => platformAssistantApi.credit(tenantId, credits, note.trim() || undefined),
    onSuccess: (r) => {
      toast({ title: credits > 0 ? "Credit added" : "Credit removed", description: `Balance is now ${formatCurrency(creditsToKes(r.balanceCredits))}` });
      setNote("");
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast({ title: "Couldn't change the credit", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">Assistant credit</h1>
        <p className="text-sm text-muted-foreground">Prepaid AI credit for each ISP's support assistant. When it runs out, chats go to the ISP's own team.</p>
      </header>

      <AiSwitchCard />

      <article className="rounded-2xl border border-border/60 bg-card p-5">
        <div className="mb-4 flex items-center gap-2">
          <Bot className="h-5 w-5 text-primary" />
          <h2 className="font-display text-lg font-bold">Add or remove credit</h2>
        </div>
        <form
          className="grid gap-4 md:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) credit.mutate();
          }}
        >
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="assistant-tenant">ISP</Label>
            <Select value={tenantId || undefined} onValueChange={setTenantId}>
              <SelectTrigger id="assistant-tenant"><SelectValue placeholder="Select ISP" /></SelectTrigger>
              <SelectContent>
                {(tenants.data ?? []).map((t) => <SelectItem key={t.id} value={t.id}>{t.name} ({t.slug})</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="assistant-kes">Amount (KES)</Label>
            <Input id="assistant-kes" type="number" step="0.01" value={kes} onChange={(e) => setKes(e.target.value)} />
            <p className="text-xs text-muted-foreground">Use a minus sign to take credit back.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="assistant-note">Note</Label>
            <Input id="assistant-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="M-Pesa receipt / reason" />
          </div>
          <div className="md:col-span-2">
            <Button type="submit" disabled={!valid || credit.isPending}>
              {credit.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {credits < 0 ? "Remove credit" : "Add credit"}
            </Button>
          </div>
        </form>
      </article>

      <article className="rounded-2xl border border-border/60 bg-card p-5">
        <h2 className="mb-3 font-display text-lg font-bold">This month</h2>
        {usage.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : usage.error ? (
          <p className="text-sm text-danger">{errorMessage(usage.error)}</p>
        ) : !usage.data?.length ? (
          <p className="text-sm text-muted-foreground">No ISP has set up the assistant yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">ISP</th>
                  <th className="py-2 pr-4 font-medium">Assistant</th>
                  <th className="py-2 pr-4 text-right font-medium">Chats</th>
                  <th className="py-2 pr-4 text-right font-medium">Charged</th>
                  <th className="py-2 pr-4 text-right font-medium">Our cost</th>
                  <th className="py-2 text-right font-medium">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {usage.data.map((r) => (
                  <tr key={r.tenantId}>
                    <td className="py-2 pr-4 font-medium">{r.name}</td>
                    <td className="py-2 pr-4 text-muted-foreground">{r.enabled ? (r.tier === "advanced" ? "Advanced" : "Standard") : "Off"}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{r.monthConversations}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{formatCurrency(creditsToKes(r.monthSpentCredits))}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">${r.monthProviderCostUsd.toFixed(2)}</td>
                    <td className="py-2 text-right tabular-nums">{formatCurrency(creditsToKes(r.balanceCredits))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>
    </div>
  );
}
