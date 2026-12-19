import * as React from "react";
import { cn } from "@/lib/utils";

export interface MoneyProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Amount in whole shillings (or cents when `minor` is set). */
  amount: number;
  minor?: boolean;
  currency?: string;
  /** Show two decimals. Off by default: KES prices are whole numbers. */
  decimals?: boolean;
  /** Render the currency code smaller and muted, for large figures. */
  quietCurrency?: boolean;
}

/** KES amounts with tabular figures, e.g. "KES 2,500". */
export function Money({
  amount,
  minor = false,
  currency = "KES",
  decimals = false,
  quietCurrency = false,
  className,
  ...props
}: MoneyProps) {
  const value = minor ? amount / 100 : amount;
  const formatted = value.toLocaleString("en-KE", {
    minimumFractionDigits: decimals ? 2 : 0,
    maximumFractionDigits: decimals ? 2 : 0,
  });
  return (
    <span className={cn("num whitespace-nowrap", className)} {...props}>
      <span className={quietCurrency ? "mr-1 text-[0.7em] font-medium text-muted-foreground" : undefined}>
        {currency}
      </span>
      {quietCurrency ? "" : " "}
      {formatted}
    </span>
  );
}
