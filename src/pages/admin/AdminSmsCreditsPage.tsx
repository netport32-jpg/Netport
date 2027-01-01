import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Money } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { OwnGatewayNote, SmsTopUp } from "@/components/admin/messages/Wallet";
import { useSmsWallet } from "@/components/admin/messages/useSmsWallet";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { AiCreditSection } from "@/components/admin/billing/AiCreditSection";
import { useCheckoutReturn } from "@/components/admin/billing/useCheckoutReturn";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

const PAYMENT_STATUS: Record<string, { label: string; tone: "success" | "info" | "danger" | "warning" }> = {
  success: { label: "Added", tone: "success" },
  processing: { label: "Waiting", tone: "info" },
  pending_approval: { label: "Being checked", tone: "warning" },
  failed: { label: "Didn't go through", tone: "danger" },
  rejected: { label: "Not found", tone: "danger" },
};

/** Your NetPort account, SMS & AI credits: money for messages and for the assistant, added when a payment is confirmed. */
export default function AdminSmsCreditsPage() {
  const { can } = useAdminPermissions();
  const wallet = useSmsWallet();
  useCheckoutReturn();

  if (wallet.isLoading) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (wallet.isError || !wallet.data) {
    return <EmptyState title="Could not load the message balance" description={errorMessage(wallet.error)} action={<Button onClick={() => wallet.refetch()}>Retry</Button>} />;
  }
  const { sms, receiving } = wallet.data;

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">SMS & AI credits</h1>
        <p className="text-sm text-muted-foreground">Money for messages sent through NetPort's SMS line: sign-in codes, receipts, reminders and your own messages.</p>
      </header>

      <section className="grid gap-3 sm:grid-cols-3">
        <div className={cn("rounded-xl border bg-card p-4", sms.lowBalance ? "border-warning/50" : "border-border")}>
          <p className="text-xs text-muted-foreground">Message balance</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums"><Money amount={sms.balanceKes} decimals /></p>
          <p className={cn("text-xs", sms.lowBalance ? "text-warning" : "text-muted-foreground")}>{sms.lowBalance ? "Running low: " : ""}about {sms.messagesLeft.toLocaleString("en-KE")} messages</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">One message costs</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">
            <Money amount={sms.priceKes} decimals />
          </p>
          <p className="text-xs text-muted-foreground">for each 160 characters</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Sent through</p>
          <p className="mt-1 font-semibold">{sms.ownGateways > 0 ? "Your own SMS gateway" : "NetPort's SMS line"}</p>
          {can("messages.view") && <Link to="/admin/messages" className="text-xs text-primary underline-offset-4 hover:underline">See sent messages</Link>}
        </div>
      </section>

      {sms.ownGateways > 0 && <OwnGatewayNote fallback={sms.platformFallback} />}

      <section aria-labelledby="topup-title" className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 id="topup-title" className="mb-3 text-base font-semibold">Top up messages</h2>
        <SmsTopUp sms={sms} receiving={receiving} />
      </section>

      {can("billing.manage") && <BillingExtras />}
    </div>
  );
}

/** Past payments and the assistant credit belong to the NetPort bill. */
function BillingExtras() {
  const billing = useQuery({ queryKey: ["admin", "saas-billing"], queryFn: adminApi.getSaasBilling });
  const history = useQuery({ queryKey: ["admin", "saas-billing", "payments"], queryFn: adminApi.listSaasPayments });
  const topUps = (history.data?.data ?? []).filter((p) => p.kind === "sms_credits").slice(0, 10);
  return (
    <>
      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="mb-3 text-base font-semibold">Recent top-ups</h2>
        {topUps.length === 0 ? (
          <p className="text-sm text-muted-foreground">No top-ups yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead className="text-right">Added</TableHead>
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
                    <TableCell className="text-right tabular-nums">{p.creditKes !== undefined ? <Money amount={p.creditKes} decimals /> : p.segments ? `${p.segments.toLocaleString("en-KE")} SMS` : "—"}</TableCell>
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

      {billing.data ? <AiCreditSection ai={billing.data.ai} /> : billing.isError ? <EmptyState title="Could not load the assistant credit" description={errorMessage(billing.error)} action={<Button onClick={() => billing.refetch()}>Retry</Button>} /> : <Skeleton className="h-48 w-full rounded-xl" />}
    </>
  );
}
