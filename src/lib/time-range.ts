/** Time-window presets for log and report filters. Everything is computed in the viewer's local time. */
export type RangePreset = "all" | "1h" | "today" | "yesterday" | "24h" | "7d" | "30d" | "90d" | "custom";

export const RANGE_PRESETS: { value: RangePreset; label: string }[] = [
  { value: "all", label: "Any time" },
  { value: "1h", label: "Last hour" },
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "custom", label: "Pick dates…" },
];

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** "2026-12-22" (from a date input) → local midnight, or null when empty or invalid. */
function parseDay(v: string | undefined): Date | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const out = new Date(y, m - 1, d);
  return Number.isNaN(out.getTime()) ? null : out;
}

/**
 * The window a preset means right now, as ISO strings: `from` inclusive, `to` exclusive.
 * For custom ranges both days are included (the end day runs to midnight after it).
 */
export function rangeFor(
  preset: RangePreset,
  custom: { from?: string; to?: string } = {},
  now: Date = new Date(),
): { from?: string; to?: string } {
  const iso = (d: Date) => d.toISOString();
  switch (preset) {
    case "all":
      return {};
    case "1h":
      return { from: iso(new Date(now.getTime() - 3600_000)) };
    case "today":
      return { from: iso(startOfDay(now)) };
    case "yesterday":
      return { from: iso(addDays(startOfDay(now), -1)), to: iso(startOfDay(now)) };
    case "24h":
      return { from: iso(new Date(now.getTime() - 86_400_000)) };
    case "7d":
      return { from: iso(addDays(startOfDay(now), -6)) };
    case "30d":
      return { from: iso(addDays(startOfDay(now), -29)) };
    case "90d":
      return { from: iso(addDays(startOfDay(now), -89)) };
    case "custom": {
      const f = parseDay(custom.from);
      const t = parseDay(custom.to);
      if (f && t && t < f) return { from: iso(t), to: iso(addDays(f, 1)) };
      return { from: f ? iso(f) : undefined, to: t ? iso(addDays(t, 1)) : undefined };
    }
  }
}
