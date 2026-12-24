import { useState } from "react";
import { Link } from "react-router-dom";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { CalendarClock, Receipt, X } from "lucide-react";
import { adminApi } from "@/lib/admin-api";
import { formatDate } from "@/lib/format";
import { formatKes } from "@/config/pricing";
import { cn } from "@/lib/utils";

/** Also refreshed every few minutes, so a bill shows up without reloading the page. */
export const billNoticeQuery = queryOptions({
  queryKey: ["admin", "saas-billing", "notice"],
  queryFn: adminApi.getSaasNotice,
  staleTime: 60_000,
  refetchInterval: 5 * 60_000,
  retry: false,
});

const HIDDEN_KEY = "netport-bill-notice-hidden";
const DAY = 86_400_000;

/**
 * A NetPort bill to pay, on every console page until it is paid. It can be hidden until it is
 * late. In the trial's last 3 days: what happens next, so nobody fears being cut off.
 */
export function BillNotice() {
  const { data } = useQuery(billNoticeQuery);
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN_KEY));
  if (!data) return null;
  const { bill, trial } = data;
  const trialEnding = !bill && trial && new Date(trial.endsAt).getTime() - Date.now() < 3 * DAY;
  if (!bill && !trialEnding) return null;

  const key = bill ? bill.id : `trial:${trial!.endsAt}`;
  const late = !!bill?.overdue;
  if (!late && hidden === key) return null;
  const Icon = bill ? Receipt : CalendarClock;
  return (
    <div
      role={late ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 border-b px-4 py-2 text-sm",
        late ? "border-danger/30 bg-danger-soft text-danger" : "border-warning/30 bg-warning-soft text-warning",
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p className="flex-1">
        {bill ? (
          <>
            {late
              ? `Your NetPort bill of ${formatKes(bill.amountKes)} is late. Pay before ${formatDate(bill.pauseAt)} to keep the workspace running.`
              : `Your NetPort bill of ${formatKes(bill.amountKes)} is ready. Please pay by ${formatDate(bill.dueAt)}.`}{" "}
            <Link to="/admin/billing" className="font-semibold underline underline-offset-2">
              See and pay the bill
            </Link>
          </>
        ) : (
          <>
            Your free trial ends on {formatDate(trial!.endsAt)}. Everything keeps working and there is nothing to pay that day: your first bill comes on{" "}
            {formatDate(trial!.firstBillAt)}.{" "}
            <Link to="/admin/billing" className="font-semibold underline underline-offset-2">
              See your price
            </Link>
          </>
        )}
      </p>
      {!late && (
        <button
          type="button"
          aria-label="Hide this message"
          className="-m-1 rounded p-1 hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            localStorage.setItem(HIDDEN_KEY, key);
            setHidden(key);
          }}
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
