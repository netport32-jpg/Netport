import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, MapPin, Router as RouterIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { accountNumberLabel, paymentRoutingApi, type RouteTarget, type RoutingAccount, type RoutingTable } from "@/lib/payment-routing-api";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";

const INHERIT = "__inherit__";
const QK = ["admin", "payment-routes"] as const;

/**
 * "Where payments go": the ISP's own accounts assigned per site and router. Anything left on
 * "inherit" uses the next rule (router → site → default), and each row says what that resolves to.
 */
export function PaymentRoutingPanel() {
  const qc = useQueryClient();
  const table = useQuery({ queryKey: QK, queryFn: paymentRoutingApi.table });

  const set = useMutation({
    mutationFn: (v: { target: RouteTarget; id: string; accountId: string | null }) => paymentRoutingApi.set(v.target, v.id, v.accountId),
    // Optimistic: the select reflects the choice immediately, rolled back on error.
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: QK });
      const prev = qc.getQueryData<RoutingTable>(QK);
      if (prev) {
        const key = v.target === "site" ? "sites" : "routers";
        qc.setQueryData<RoutingTable>(QK, { ...prev, [key]: prev[key].map((r) => (r.id === v.id ? { ...r, collectionAccountId: v.accountId } : r)) });
      }
      return { prev };
    },
    onError: (e, _v, c) => {
      if (c?.prev) qc.setQueryData(QK, c.prev);
      toast({ title: "Couldn't change where payments go", description: errorMessage(e), variant: "destructive" });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: QK }),
  });

  const data = table.data;
  const accounts = useMemo(() => new Map((data?.accounts ?? []).map((a) => [a.id, a])), [data]);
  const active = (data?.accounts ?? []).filter((a) => a.isActive);
  const fallback = active.find((a) => a.isDefault) ?? active[0] ?? null;
  const usable = (id: string | null) => (id ? accounts.get(id) : undefined)?.isActive ? accounts.get(id!)! : null;

  if (table.isLoading) return <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 rounded-lg" />)}</div>;
  if (!data || !active.length) {
    return (
      <EmptyState
        icon={Landmark}
        title="Add a Paybill or Till first"
        description="Payments always go to your own M-Pesa accounts. Add one in Settings, then choose which routers and sites use it."
        action={<Link className="text-sm font-medium text-primary underline-offset-4 hover:underline" to="/admin/settings?tab=payments">Open payment settings</Link>}
      />
    );
  }

  const siteName = new Map(data.sites.map((s) => [s.id, s]));
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
        <div className="text-sm text-muted-foreground">Default for everything not set below</div>
        <div className="mt-1 font-medium">{fallback ? <>{fallback.displayName} · <span className="font-mono text-sm">{accountNumberLabel(fallback)}</span></> : "None"}</div>
        <p className="mt-2 text-xs text-muted-foreground">
          Order: customer → router → site → default. The Paybill a subscriber sees in the app is always the one their prompt goes to.
          {data.customerOverrides > 0 && ` ${data.customerOverrides} customer${data.customerOverrides === 1 ? " has" : "s have"} a personal override.`}
        </p>
      </div>

      {data.sites.length > 0 && (
        <RouteTable title="Sites" icon={MapPin}>
          {data.sites.map((s) => (
            <RouteRow
              key={s.id}
              name={s.name}
              value={s.collectionAccountId}
              accounts={active}
              inheritsLabel={fallback ? `Default (${fallback.displayName})` : "Default"}
              stale={!!s.collectionAccountId && !usable(s.collectionAccountId)}
              onChange={(accountId) => set.mutate({ target: "site", id: s.id, accountId })}
            />
          ))}
        </RouteTable>
      )}

      <RouteTable title="Routers" icon={RouterIcon}>
        {data.routers.length === 0 && <li className="px-4 py-3 text-sm text-muted-foreground">No routers yet.</li>}
        {data.routers.map((r) => {
          const site = r.siteId ? siteName.get(r.siteId) : undefined;
          const viaSite = usable(site?.collectionAccountId ?? null);
          const inherits = viaSite ? `Site ${site!.name} (${viaSite.displayName})` : fallback ? `Default (${fallback.displayName})` : "Default";
          return (
            <RouteRow
              key={r.id}
              name={r.name}
              sub={site?.name}
              value={r.collectionAccountId}
              accounts={active}
              inheritsLabel={inherits}
              stale={!!r.collectionAccountId && !usable(r.collectionAccountId)}
              onChange={(accountId) => set.mutate({ target: "router", id: r.id, accountId })}
            />
          );
        })}
      </RouteTable>
    </div>
  );
}

function RouteTable({ title, icon: Icon, children }: { title: string; icon: typeof MapPin; children: React.ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      <h3 className="flex items-center gap-2 border-b border-border bg-surface-sunken px-4 py-2.5 text-sm font-medium">
        <Icon className="h-4 w-4 text-muted-foreground" /> {title}
      </h3>
      <ul className="divide-y divide-border">{children}</ul>
    </section>
  );
}

function RouteRow({
  name, sub, value, accounts, inheritsLabel, stale, onChange,
}: {
  name: string;
  sub?: string;
  value: string | null;
  accounts: RoutingAccount[];
  inheritsLabel: string;
  stale: boolean;
  onChange: (accountId: string | null) => void;
}) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="truncate font-medium">{name}</div>
        {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
        {stale && <div className="text-xs text-warning">The chosen account is switched off, so the next rule applies.</div>}
      </div>
      <Select value={value && !stale ? value : INHERIT} onValueChange={(v) => onChange(v === INHERIT ? null : v)}>
        <SelectTrigger className="sm:w-80" aria-label={`Account for ${name}`}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={INHERIT}>Inherit: {inheritsLabel}</SelectItem>
          {accounts.map((a) => (
            <SelectItem key={a.id} value={a.id}>{a.displayName} · {accountNumberLabel(a)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </li>
  );
}
