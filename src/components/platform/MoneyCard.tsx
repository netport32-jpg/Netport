import { useQuery } from "@tanstack/react-query";
import { Wallet } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { platformApi } from "@/lib/platform-api";
import { formatKes } from "@/lib/platform-types";

const KIND_LABEL: Record<string, string> = { saas_invoice: "Invoices", plan_start: "Plan starts", prepay: "Paid ahead", sms_credits: "Message top-ups", ai_credits: "AI credit" };
const monthName = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-GB", { month: "short", year: "2-digit" });

/** Overview: service NetPort still owes (credits sold, not used), cash by month, and trials → paying. */
export function MoneyCard() {
  const { data, isLoading } = useQuery({ queryKey: ["plat", "money"], queryFn: platformApi.money });
  if (isLoading || !data) return <Skeleton className="h-64 w-full rounded-xl" />;
  const o = data.owedInService;
  const months = data.cashByMonth.slice(-6);
  const max = Math.max(1, ...months.map((m) => m.total));
  return (
    <section className="rounded-xl border border-border/60 bg-card">
      <h2 className="flex items-center gap-2 border-b border-border/60 px-4 py-3 text-sm font-semibold">
        <Wallet className="h-4 w-4" /> Money
      </h2>
      <div className="grid gap-4 p-4 lg:grid-cols-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Owed in service</p>
          <p className="mt-1 text-xs text-muted-foreground">Credits ISPs paid for but haven't used. Keep at least this much prepaid with the SMS and AI providers.</p>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between"><dt>Message balances</dt><dd className="num">{formatKes(o.smsKes)} <span className="text-xs text-muted-foreground">(about {o.smsSegments.toLocaleString("en-KE")} SMS)</span></dd></div>
            <div className="flex justify-between"><dt>AI credit</dt><dd className="num">{formatKes(o.aiKes)} <span className="text-xs text-muted-foreground">(≈ US${o.aiCostUsdEstimate} at cost)</span></dd></div>
            <div className="flex justify-between"><dt>Plans paid ahead</dt><dd className="num">{formatKes(o.advanceKes)}</dd></div>
          </dl>
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Cash in, last 6 months</p>
          <div className="mt-3 space-y-1.5">
            {months.length === 0 && <p className="text-sm text-muted-foreground">No payments yet.</p>}
            {months.map((m) => (
              <div key={m.month} className="flex items-center gap-2 text-xs" title={Object.entries(m).filter(([k]) => k in KIND_LABEL).map(([k, v]) => `${KIND_LABEL[k]}: ${formatKes(Number(v))}`).join("\n")}>
                <span className="w-12 shrink-0 text-muted-foreground">{monthName(m.month)}</span>
                <span className="h-2.5 rounded-full bg-primary" style={{ width: `${Math.max(2, (m.total / max) * 100)}%` }} />
                <span className="num shrink-0">{formatKes(m.total)}</span>
              </div>
            ))}
          </div>
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Sign-ups → paying</p>
          <table className="mt-2 w-full text-xs">
            <thead className="text-muted-foreground">
              <tr><th className="text-left font-normal">Month</th><th className="text-right font-normal">Signed up</th><th className="text-right font-normal">Paid</th><th className="text-right font-normal">Left</th></tr>
            </thead>
            <tbody>
              {data.trialFunnel.slice(-6).map((f) => (
                <tr key={f.month}>
                  <td>{monthName(f.month)}</td>
                  <td className="num text-right">{f.signups}</td>
                  <td className="num text-right">{f.paid}{f.signups ? <span className="text-muted-foreground"> ({Math.round((f.paid / f.signups) * 100)}%)</span> : null}</td>
                  <td className="num text-right">{f.left}</td>
                </tr>
              ))}
              {!data.trialFunnel.length && <tr><td colSpan={4} className="text-muted-foreground">No sign-ups yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
