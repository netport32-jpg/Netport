import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { adminApi } from "@/lib/admin-api";

export interface AllowlistEntry {
  id: string;
  fullName: string;
  accountNumber: string;
}

/** Pick the named customers who may buy an "allowlist" package (custom quotes, §21). */
export function AllowlistPicker({ value, onChange }: { value: AllowlistEntry[]; onChange: (v: AllowlistEntry[]) => void }) {
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(term.trim()), 250);
    return () => window.clearTimeout(t);
  }, [term]);

  const { data: results = [], isFetching } = useQuery({
    queryKey: ["admin", "customers", "pick", search],
    queryFn: () => adminApi.listCustomers(search),
    enabled: search.length >= 2,
    staleTime: 30_000,
  });
  const chosen = new Set(value.map((v) => v.id));
  const add = (c: AllowlistEntry) => {
    if (!chosen.has(c.id)) onChange([...value, { id: c.id, fullName: c.fullName, accountNumber: c.accountNumber }]);
    setTerm("");
  };

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Search by name, phone or account"
          className="pl-8"
          aria-label="Search customers to allow"
        />
        {search.length >= 2 && term && (
          <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-md border border-border bg-popover p-1 shadow-md" role="listbox">
            {results.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">{isFetching ? "Searching…" : "No customers found"}</li>}
            {results.slice(0, 8).map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  disabled={chosen.has(c.id)}
                  onClick={() => add(c)}
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-50"
                >
                  <span>{c.fullName}</span>
                  <span className="font-mono text-xs text-muted-foreground">{c.accountNumber}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {value.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nobody yet. Only customers listed here can see and buy this package.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((c) => (
            <li key={c.id} className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-sunken px-2 py-0.5 text-xs">
              {c.fullName} <span className="font-mono text-muted-foreground">{c.accountNumber}</span>
              <button type="button" onClick={() => onChange(value.filter((v) => v.id !== c.id))} aria-label={`Remove ${c.fullName}`} className="ml-0.5 rounded hover:text-danger">
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
