import * as React from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface EmptyStateProps extends React.HTMLAttributes<HTMLDivElement> {
  icon?: LucideIcon;
  title: string;
  /** One sentence: why it's empty and what happens next. */
  description?: React.ReactNode;
  /** Usually one primary <Button>. */
  action?: React.ReactNode;
  /** Use "inline" inside cards and tables, "page" for a whole empty screen. */
  variant?: "inline" | "page";
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  variant = "inline",
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center text-center",
        variant === "page" ? "mx-auto max-w-sm py-16" : "rounded-xl border border-dashed px-6 py-10",
        className,
      )}
      {...props}
    >
      {Icon && (
        <span className="grid h-10 w-10 place-items-center rounded-lg bg-surface-sunken text-muted-foreground">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
      )}
      <p className={cn("font-semibold", Icon && "mt-4")}>{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
