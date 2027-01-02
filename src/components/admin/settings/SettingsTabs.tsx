import { useRef, type KeyboardEvent } from "react";
import { Building2, CreditCard, Smartphone, MessageSquareText, ListChecks } from "lucide-react";
import { cn } from "@/lib/utils";

export const SETTINGS_TABS = [
  { id: "brand", label: "Business & brand", hint: "Name, logo, colour, fonts, support contacts", icon: Building2 },
  { id: "payments", label: "Payments", hint: "M-Pesa, Paystack and bank accounts", icon: CreditCard },
  { id: "app", label: "Customer app", hint: "Sign-in, features, website, Android, domain, terms", icon: Smartphone },
  { id: "messages", label: "Messages", hint: "Automatic messages, sender name, your SMS gateways", icon: MessageSquareText },
  { id: "rules", label: "Service rules", hint: "New customers, package changes, extra fields", icon: ListChecks },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

/** Settings sections as tabs (WAI-ARIA tabs pattern: arrow keys move between them). */
export function SettingsTabs({ value, onChange, tabs }: { value: SettingsTab; onChange: (t: SettingsTab) => void; tabs: readonly (typeof SETTINGS_TABS)[number][] }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = tabs.length;
    const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? (i + 1) % n : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label="Settings sections" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 lg:grid lg:grid-cols-5">
      {tabs.map((t, i) => {
        const active = t.id === value;
        const Icon = t.icon;
        return (
          <button
            key={t.id}
            ref={(el) => (refs.current[i] = el)}
            type="button"
            role="tab"
            id={`settings-tab-${t.id}`}
            aria-selected={active}
            aria-controls={`settings-panel-${t.id}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKey(e, i)}
            className={cn(
              "flex min-w-[11rem] shrink-0 items-start gap-3 rounded-xl border p-3 text-left transition-colors lg:min-w-0",
              active ? "border-primary bg-card shadow-xs ring-1 ring-primary" : "border-border bg-card/60 hover:bg-card",
            )}
          >
            <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", active ? "text-primary" : "text-muted-foreground")} aria-hidden />
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{t.label}</span>
              <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{t.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
