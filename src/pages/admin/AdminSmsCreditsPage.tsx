import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Money } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PayNetPort } from "@/components/admin/billing/PayNetPort";
import { AiCreditSection } from "@/components/admin/billing/AiCreditSection";
import { useCheckoutReturn } from "@/components/admin/billing/useCheckoutReturn";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useAuth } from "@/stores/auth";
import { cn } from "@/lib/utils";
import { smsForKes } from "@/lib/topup-bonus";

const QUICK = [500, 1000, 2500, 5000];
const PAYMENT_STATUS: Record<string, { label: string; tone: "success" | "info" | "danger" | "warning" }> = {
  success: { label: "Added", tone: "success" },
  processing: { label: "Waiting", tone: "info" },
  pending_approval: { label: "Being checked", tone: "warning" },
  failed: { label: "Didn't go through", tone: "danger" },
  rejected: { label: "Not found", tone: "danger" },
};

/** Your NetPort account → SMS & AI credits: type an amount, choose how to pay, credits are added when it's confirmed. */
export default function AdminSmsCreditsPage() {
  const qc = useQueryClient();
  const session = useAuth((s) => s.session);
  const defaultPhone = session?.user.phone?.replace(/^254/, "0") ?? "";
  const billing = useQuery({ queryKey: ["admin", "saas-billing"], queryFn: adminApi.getSaasBilling });
  const history = useQuery({ queryKey: ["admin", "saas-billing", "payments"], queryFn: adminApi.listSaasPayments });
  useCheckoutReturn();
  const [amount, setAmount] = useState("1000");

  if (billing.isLoading) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (billing.isError || !billing.data) {
    return <EmptyState title="Could not load SMS credits" description={errorMessage(billing.error)} action={<Button onClick={() => billing.refetch()}>Retry</Button>} />;
  }
  const { sms, receiving } = billing.data;
  const kes = Math.floor(Number(amount) || 0);
  const valid = kes >= sms.minTopUpKes;
  const smsCount = smsForKes(kes, sms.priceKesPerSegment);
  const topUps = (history.data?.data ?? []).filter((p) => p.kind === "sms_credits").slice(0, 10);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "saas-billing"] });
  };

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">SMS & AI credits</h1>
        <p className="text-sm text-muted-foreground">For messages sent through NetPort's SMS line: sign-in codes, receipts, reminders and your own messages.</p>
      </header>

      <section className="grid gap-3 sm:grid-cols-3">
        <div className={cn("rounded-xl border bg-card p-4", sms.lowBalance ? "border-warning/50" : "border-border")}>
          <p className="text-xs text-muted-foreground">SMS left</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{sms.balanceSegments.toLocaleString("en-KE")}</p>
          {sms.lowBalance && <p className="text-xs text-warning">Running low</p>}
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Price</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">
            <Money amount={sms.priceKesPerSegment} decimals />
          </p>
          <p className="text-xs text-muted-foreground">per SMS of up to 160 characters</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Sent through</p>
          <p className="mt-1 font-semibold">{sms.ownGateways > 0 ? "Your own SMS gateway" : "NetPort's SMS line"}</p>
          <Link to="/admin/settings?tab=messages" className="text-xs text-primary underline-offset-4 hover:underline">
            Change in Messages settings
          </Link>
        </div>
      </section>

      {sms.ownGateways > 0 && (
        <p className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          {sms.platformFallback
            ? "You send through your own gateway. NetPort credits are only used if it fails, so a small balance is enough."
            : "You send through your own gateway and NetPort's line is off as a fallback, so you don't need NetPort credits."}
        </p>
      )}

      <section aria-labelledby="topup-title" className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 id="topup-title" className="text-base font-semibold">Top up</h2>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="w-44">
            <Label htmlFor="sms-amount">Amount (KES)</Label>
            <Input id="sms-amount" className="mt-1" type="number" inputMode="numeric" min={sms.minTopUpKes} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Quick amounts">
            {QUICK.map((q) => (
              <Button key={q} type="button" size="sm" variant={kes === q ? "default" : "outline"} onClick={() => setAmount(String(q))}>
                {q.toLocaleString("en-KE")}
              </Button>
            ))}
          </div>
        </div>
        <p className="mt-2 text-sm text-muted-foreground" aria-live="polite">
          {valid ? (
            <>
              You get <b className="text-foreground">{smsCount.total.toLocaleString("en-KE")} SMS</b>
              {smsCount.bonus > 0 ? ` (includes ${smsCount.bonus.toLocaleString("en-KE")} bonus, ${smsCount.bonusPct}% extra)` : kes < 1_000 ? ". Top up KES 1,000 or more for 3% extra, 5,000 for 6%, 10,000 for 10%" : ""}.
            </>
          ) : (
            `The smallest top-up is KES ${sms.minTopUpKes}.`
          )}
        </p>
        <div className="mt-4">
          <PayNetPort
            key={kes}
            amountKes={kes}
            receiving={receiving}
            accountHint="SMSCREDITS"
            defaultPhone={defaultPhone}
            disabled={!valid}
            checkout={() => adminApi.checkoutSmsCredits(kes)}
            stk={(phone) => adminApi.stkSmsCredits({ amountKes: kes, phone })}
            claim={(provider, reference) => adminApi.claimSmsCredits({ amountKes: kes, provider, reference })}
            onPaid={() => {
              refresh();
              void history.refetch();
            }}
          />
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="mb-3 text-base font-semibold">Recent top-ups</h2>
        {topUps.length === 0 ? (
          <p className="text-sm text-muted-foreground">No top-ups yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">SMS</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {topUps.map((p) => {
                const st = PAYMENT_STATUS[p.status] ?? { label: p.status, tone: "info" as const };
                return (
                  <TableRow key={p.id}>
                    <TableCell>{formatDate(p.createdAt)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Money amount={p.amountKes} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{p.segments?.toLocaleString("en-KE") ?? "—"}</TableCell>
                    <TableCell>
                      <StatusBadge status="lead" label={st.label} tone={st.tone} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      <AiCreditSection ai={billing.data.ai} />
    </div>
  );
}
