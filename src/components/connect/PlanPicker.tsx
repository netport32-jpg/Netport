import { useState } from "react";
import { Button } from "@/components/ui/button";
import { HELP_ME_CHOOSE, kes } from "@/lib/connect-api";
import type { Plan } from "@/lib/types";
import { cn } from "@/lib/utils";

const FIRST = 5;

/** "10 Mbps, 30 days". Not from lib/packages: that brings the staff form checks to a phone page. */
function facts(p: Plan): string {
  const v = p.validity ?? { unit: "days", value: p.billingCycleDays };
  const unit = v.value === 1 ? v.unit.replace(/s$/, "") : v.unit;
  return `${p.speedMbps} Mbps, ${v.value} ${unit}`;
}

/** Popular packages first, otherwise the ISP's own order. */
const byPopular = (plans: Plan[]) => [...plans.filter((p) => p.isPopular), ...plans.filter((p) => !p.isPopular)];

export function PlanPicker({ plans, value, onChange, error }: { plans: Plan[]; value: string; onChange: (id: string) => void; error?: string }) {
  const [all, setAll] = useState(false);
  const sorted = byPopular(plans);
  const shown = all ? sorted : sorted.slice(0, FIRST);
  const row = (id: string, title: string, sub: string, price?: string) => (
    <label
      key={id}
      className={cn(
        "flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border bg-card px-4 py-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        value === id ? "border-primary bg-primary-soft" : error ? "border-danger" : "border-border",
      )}
    >
      <input type="radio" name="plan" value={id} checked={value === id} onChange={() => onChange(id)} className="h-5 w-5 shrink-0 accent-[hsl(var(--primary))]" />
      <span className="min-w-0 flex-1">
        <span className="block break-words font-semibold">{title}</span>
        <span className="block text-sm text-muted-foreground">{sub}</span>
      </span>
      {price && <span className="num shrink-0 font-semibold">{price}</span>}
    </label>
  );
  return (
    <fieldset className="space-y-2" aria-describedby={error ? "plan-error" : undefined}>
      <legend className="mb-2 text-sm font-medium">Package</legend>
      {shown.map((p) => row(p.id, p.name, facts(p), kes(p.price)))}
      {row(HELP_ME_CHOOSE, "Help me choose", "The team will help you pick when they call.")}
      {!all && sorted.length > FIRST && (
        <Button type="button" variant="ghost" size="lg" className="w-full" onClick={() => setAll(true)}>
          Show all {sorted.length} packages
        </Button>
      )}
      {error && <p id="plan-error" className="text-sm text-danger">{error}</p>}
    </fieldset>
  );
}
