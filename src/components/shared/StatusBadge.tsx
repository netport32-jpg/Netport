import { cn } from "@/lib/utils";
import type { AccountStatus, PaymentStatus, SubscriptionStatus } from "@/lib/types";

type AnyStatus = AccountStatus | PaymentStatus | SubscriptionStatus | "in_progress" | "open" | "closed" | "resolved";

const styles: Record<string, string> = {
  active: "bg-success/10 text-success ring-success/30",
  success: "bg-success/10 text-success ring-success/30",
  pending: "bg-warning/15 text-warning ring-warning/40",
  processing: "bg-info/10 text-info ring-info/30",
  suspended: "bg-destructive/10 text-destructive ring-destructive/30",
  expired: "bg-destructive/10 text-destructive ring-destructive/30",
  failed: "bg-destructive/10 text-destructive ring-destructive/30",
  cancelled: "bg-muted text-muted-foreground ring-border",
  refunded: "bg-info/10 text-info ring-info/30",
  open: "bg-info/10 text-info ring-info/30",
  in_progress: "bg-warning/15 text-warning ring-warning/40",
  resolved: "bg-success/10 text-success ring-success/30",
  closed: "bg-muted text-muted-foreground ring-border",
};

const labels: Record<string, string> = {
  in_progress: "In progress",
  duplicate: "Repeat",
};

export function StatusBadge({ status, className }: { status: AnyStatus; className?: string }) {
  const cls = styles[status] ?? "bg-muted text-muted-foreground ring-border";
  const label = labels[status] ?? status.charAt(0).toUpperCase() + status.slice(1);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1",
        cls,
        className,
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}
