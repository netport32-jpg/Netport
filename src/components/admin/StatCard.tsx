import { cn } from "@/lib/utils";
import type { LucideIcon } from "lucide-react";

interface StatCardProps {
  label: string;
  value: string | number | React.ReactNode;
  hint?: string;
  delta?: { value: number; positive?: boolean };
  icon: LucideIcon;
  accent?: "primary" | "info" | "warning" | "destructive" | "success";
}

const accentMap: Record<NonNullable<StatCardProps["accent"]>, string> = {
  primary: "bg-primary-soft text-primary",
  info: "bg-info-soft text-info",
  warning: "bg-warning-soft text-warning",
  destructive: "bg-danger-soft text-danger",
  success: "bg-success-soft text-success",
};

export function StatCard({ label, value, hint, delta, icon: Icon, accent = "primary" }: StatCardProps) {
  return (
    <article className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <div className="mt-1.5 text-2xl font-semibold tracking-tight num md:text-[1.75rem]">{value}</div>
          {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
          {delta && (
            <p className={cn("mt-2 inline-flex items-center gap-1 text-xs font-semibold", delta.positive ? "text-success" : "text-danger")}>
              {delta.positive ? "▲" : "▼"} {Math.abs(delta.value)}%
              <span className="font-normal text-muted-foreground">vs last month</span>
            </p>
          )}
        </div>
        <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", accentMap[accent])}>
          <Icon className="h-4 w-4" strokeWidth={2.2} />
        </span>
      </div>
    </article>
  );
}
