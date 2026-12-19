import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Receipt, Search, User } from "lucide-react";
import { Input } from "@/components/ui/input";
import { controlApi, type SearchHit } from "@/lib/control-api";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * One box for phone, account number, name, M-Pesa code, MAC, IP or PPPoE username
 * (MASTER_PLAN §7.2). "/" focuses it from anywhere in the console.
 */
export function GlobalSearch({ size = "compact", autoFocus }: { size?: "compact" | "large"; autoFocus?: boolean }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const term = useDebounced(q.trim(), 250);
  const enabled = term.length >= 2;
  const { data, isFetching, error } = useQuery({ queryKey: ["search", term], queryFn: () => controlApi.search(term), enabled, staleTime: 15_000 });
  const hits = enabled ? (data ?? []) : [];

  useEffect(() => {
    if (size !== "compact") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [size]);
  useEffect(() => setActive(0), [term]);

  const go = (h: SearchHit) => {
    setOpen(false);
    setQ("");
    if (h.customerId) navigate(`/admin/customers/${h.customerId}`);
    else navigate(`/admin/payments?q=${encodeURIComponent(term)}`);
  };

  return (
    <div className={cn("relative", size === "compact" ? "w-full max-w-sm" : "w-full")}>
      <Search className={cn("pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground", size === "large" ? "h-5 w-5" : "h-4 w-4")} aria-hidden />
      <Input
        ref={input}
        type="search"
        role="combobox"
        aria-expanded={open && enabled}
        aria-controls="global-search-results"
        aria-label="Search customers and payments"
        placeholder={size === "large" ? "Phone, account, name, M-Pesa code, MAC or IP…" : "Search  ( / )"}
        className={cn("pl-9", size === "large" && "h-12 text-base pl-11")}
        value={q}
        autoFocus={autoFocus}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, hits.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter" && hits[active]) {
            e.preventDefault();
            go(hits[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
            input.current?.blur();
          }
        }}
      />
      {open && enabled && (
        <div id="global-search-results" role="listbox" className="absolute z-40 mt-1 max-h-96 w-full overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg">
          {isFetching && !data && (
            <p className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Searching…
            </p>
          )}
          {error && <p className="px-3 py-2 text-sm text-danger">{errorMessage(error)}</p>}
          {data && hits.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">Nothing matches "{term}".</p>}
          {hits.map((h, i) => (
            <button
              key={`${h.type}-${h.customerId}-${i}`}
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => go(h)}
              className={cn("flex w-full items-start gap-3 rounded-md px-3 py-2 text-left", i === active && "bg-muted")}
            >
              {h.type === "payment" ? <Receipt className="mt-0.5 h-4 w-4 text-muted-foreground" /> : <User className="mt-0.5 h-4 w-4 text-muted-foreground" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{h.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{h.subtitle}</span>
              </span>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{h.matched}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
