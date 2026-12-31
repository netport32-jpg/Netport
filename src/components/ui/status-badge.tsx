import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * One badge for every lifecycle state in NetPort. See docs/DESIGN_SYSTEM.md, "Status badges".
 * Colour is never the only signal: every state has a text label and a dot.
 */
export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral" | "primary";

export const STATUS_TONES: Record<string, { tone: StatusTone; label: string }> = {
  // Payments
  completed: { tone: "success", label: "Paid" },
  success: { tone: "success", label: "Paid" },
  paid: { tone: "success", label: "Paid" },
  pending: { tone: "warning", label: "Pending" },
  processing: { tone: "info", label: "Processing" },
  awaiting_callback: { tone: "warning", label: "Awaiting M-Pesa" },
  failed: { tone: "danger", label: "Failed" },
  reversed: { tone: "neutral", label: "Reversed" },
  refunded: { tone: "neutral", label: "Refunded" },
  duplicate: { tone: "neutral", label: "Repeat" },
  pending_approval: { tone: "warning", label: "Awaiting approval" },
  manual: { tone: "info", label: "Manual" },
  // Subscriptions / accounts
  active: { tone: "success", label: "Active" },
  expiring: { tone: "warning", label: "Expiring" },
  grace: { tone: "warning", label: "Grace period" },
  expired: { tone: "danger", label: "Expired" },
  suspended: { tone: "danger", label: "Suspended" },
  paused: { tone: "neutral", label: "Paused" },
  cancelled: { tone: "neutral", label: "Cancelled" },
  lead: { tone: "info", label: "Lead" },
  trial: { tone: "primary", label: "Trial" },
  past_due: { tone: "warning", label: "Past due" },
  purge_scheduled: { tone: "danger", label: "Purge scheduled" },
  // Tickets
  open: { tone: "info", label: "Open" },
  in_progress: { tone: "primary", label: "In progress" },
  waiting: { tone: "warning", label: "Waiting on subscriber" },
  breached: { tone: "danger", label: "SLA breached" },
  resolved: { tone: "success", label: "Resolved" },
  closed: { tone: "neutral", label: "Closed" },
  // Routers
  online: { tone: "success", label: "Online" },
  offline: { tone: "danger", label: "Offline" },
  degraded: { tone: "warning", label: "Degraded" },
};

const TONE_CLASSES: Record<StatusTone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  neutral: "bg-muted text-muted-foreground",
  primary: "bg-primary-soft text-primary",
};

export interface StatusBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  status: string;
  /** Override the label from STATUS_TONES. */
  label?: string;
  /** Override the tone from STATUS_TONES. */
  tone?: StatusTone;
  size?: "sm" | "md";
}

export function StatusBadge({ status, label, tone, size = "sm", className, ...props }: StatusBadgeProps) {
  const known = STATUS_TONES[status];
  const t = tone ?? known?.tone ?? "neutral";
  const text = label ?? known?.label ?? status.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md font-medium",
        size === "sm" ? "px-1.5 py-0.5 text-xs" : "px-2 py-1 text-sm",
        TONE_CLASSES[t],
        className,
      )}
      {...props}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
      {text}
    </span>
  );
}
