import { useId } from "react";
import { cn } from "@/lib/utils";

export type RangePreset = "today" | "yesterday" | "7d" | "30d" | "month" | "last-month" | "90d" | "year" | "custom";

export const RANGE_PRESETS: { id: RangePreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "7d", label: "Last 7 days" },
  { id: "30d", label: "Last 30 days" },
  { id: "month", label: "This month" },
  { id: "last-month", label: "Last month" },
  { id: "90d", label: "Last 3 months" },
  { id: "year", label: "This year" },
  { id: "custom", label: "Pick dates" },
];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** From/to dates (inclusive, YYYY-MM-DD, the viewer's calendar) for a preset. */
export function presetRange(p: Exclude<RangePreset, "custom">, now = new Date()): { from: string; to: string } {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const minus = (n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - n);
  switch (p) {
    case "today":
      return { from: iso(d), to: iso(d) };
    case "yesterday":
      return { from: iso(minus(1)), to: iso(minus(1)) };
    case "7d":
      return { from: iso(minus(6)), to: iso(d) };
    case "30d":
      return { from: iso(minus(29)), to: iso(d) };
    case "90d":
      return { from: iso(minus(89)), to: iso(d) };
    case "month":
      return { from: iso(new Date(d.getFullYear(), d.getMonth(), 1)), to: iso(d) };
    case "last-month":
      return { from: iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)), to: iso(new Date(d.getFullYear(), d.getMonth(), 0)) };
    case "year":
      return { from: iso(new Date(d.getFullYear(), 0, 1)), to: iso(d) };
  }
}

/** Human label for the comparison period ("the 7 days before"). */
export function previousLabel(days: number): string {
  if (days === 1) return "the day before";
  return `the ${days} days before`;
}

export function DateRange({
  preset,
  from,
  to,
  onChange,
}: {
  preset: RangePreset;
  from: string;
  to: string;
  onChange: (v: { preset: RangePreset; from: string; to: string }) => void;
}) {
  const id = useId();
  const today = iso(new Date());
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Date range" className="flex flex-wrap gap-1.5">
        {RANGE_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={preset === p.id}
            onClick={() => onChange(p.id === "custom" ? { preset: "custom", from, to } : { preset: p.id, ...presetRange(p.id) })}
            className={cn(
              "rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
              preset === p.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted",
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      {preset === "custom" && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm" htmlFor={`${id}-from`}>
            <span className="mb-1 block font-medium">From</span>
            <input
              id={`${id}-from`}
              type="date"
              max={to}
              value={from}
              onChange={(e) => e.target.value && onChange({ preset, from: e.target.value, to })}
              className="h-10 rounded-md border border-input bg-background px-3"
            />
          </label>
          <label className="text-sm" htmlFor={`${id}-to`}>
            <span className="mb-1 block font-medium">To</span>
            <input
              id={`${id}-to`}
              type="date"
              min={from}
              max={today}
              value={to}
              onChange={(e) => e.target.value && onChange({ preset, from, to: e.target.value })}
              className="h-10 rounded-md border border-input bg-background px-3"
            />
          </label>
        </div>
      )}
    </div>
  );
}
