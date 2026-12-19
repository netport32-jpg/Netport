import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Ticket, ArrowRight } from "lucide-react";
import { useAuth } from "@/stores/auth";
import { listMyVouchers, voucherLabel } from "@/lib/portal-api";
import { formatAppDate } from "@/components/customer/helpers";

export function MyVouchersCard() {
  const session = useAuth((s) => s.session);
  const { data: vouchers } = useQuery({
    queryKey: ["me", "vouchers"],
    queryFn: listMyVouchers,
    enabled: !!session,
  });

  if (!vouchers || vouchers.length === 0) return null;

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Vouchers</h2>
        <Link
          to="/app/subscription"
          className="inline-flex items-center gap-1 text-sm font-medium text-primary"
        >
          Use now <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
      <ul className="mt-3 space-y-2">
        {vouchers.slice(0, 3).map((v) => (
          <li
            key={v.id}
            className="flex items-center gap-3 rounded-lg border border-dashed border-border bg-surface-sunken/60 p-3"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-signal-soft text-foreground">
              <Ticket className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-mono text-sm font-bold tracking-wider">{v.code}</p>
              <p className="text-xs text-muted-foreground">
                {voucherLabel(v)} · expires {formatAppDate(v.validUntil, true)}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
