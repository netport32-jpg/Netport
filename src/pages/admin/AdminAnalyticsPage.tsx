import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDownRight, ArrowUpRight, Download, Sparkles } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { DateRange, presetRange, previousLabel, type RangePreset } from "@/components/admin/reports/DateRange";
import { reportsApi, railName, type BusinessReport, type ReportFilters } from "@/lib/reports-api";
import { adminApi } from "@/lib/admin-api";
import { routerApi } from "@/lib/router-api";
import { errorMessage } from "@/lib/api";
import { formatKes } from "@/config/pricing";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { cn } from "@/lib/utils";

const nf = (n: number) => n.toLocaleString("en-KE");
const shortKes = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : nf(n));

/** Reports → Business: money, customers, support and network for any date range, with filters. */
export default function AdminAnalyticsPage() {
  const [preset, setPreset] = useState<RangePreset>("30d");
  const [range, setRange] = useState(presetRange("30d"));
  const [siteId, setSiteId] = useState("");
  const [planId, setPlanId] = useState("");
  const [service, setService] = useState<"" | "home" | "hotspot">("");
  const filters: ReportFilters = { ...range, siteId: siteId || undefined, planId: planId || undefined, service: service || undefined };

  const { data, isLoading, error } = useQuery({
    queryKey: ["reports", "business", filters],
    queryFn: () => reportsApi.business(filters),
    placeholderData: (prev) => prev,
  });
  const { data: sites } = useQuery({ queryKey: ["network", "sites"], queryFn: routerApi.listSites, staleTime: 300_000 });
  const { data: plans } = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans, staleTime: 300_000 });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Business report</h1>
          <p className="text-sm text-muted-foreground">Money in, customers won and lost, support and outages, for any dates you pick.</p>
        </div>
        {data && (
          <Button variant="outline" onClick={() => downloadCsv(data)}>
            <Download className="mr-1.5 h-4 w-4" aria-hidden /> Download CSV
          </Button>
        )}
      </header>

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <DateRange
          preset={preset}
          from={range.from}
          to={range.to}
          onChange={(v) => {
            setPreset(v.preset);
            setRange({ from: v.from, to: v.to });
          }}
        />
        <div className="flex flex-wrap gap-3 text-sm">
          <FilterSelect label="Site" value={siteId} onChange={setSiteId} options={(sites ?? []).map((s) => ({ value: s.id, label: s.name }))} all="All sites" />
          <FilterSelect label="Package" value={planId} onChange={setPlanId} options={(plans ?? []).map((p) => ({ value: p.id, label: p.name }))} all="All packages" />
          <FilterSelect
            label="Service"
            value={service}
            onChange={(v) => setService(v as "" | "home" | "hotspot")}
            options={[
              { value: "home", label: "Home (PPPoE)" },
              { value: "hotspot", label: "Hotspot" },
            ]}
            all="Home and hotspot"
          />
        </div>
      </section>

      {error && <p className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{errorMessage(error)}</p>}
      {isLoading || !data ? <Skeleton className="h-[28rem] w-full rounded-xl" /> : <Report data={data} filters={filters} />}
    </div>
  );
}

function Report({ data, filters }: { data: BusinessReport; filters: ReportFilters }) {
  const prev = previousLabel(data.range.days);
  const m = data.money;
  const hasMoney = m.revenue > 0 || m.previous > 0;
  const outageHours = Math.round((data.network.outageMinutes / 60) * 10) / 10;

  return (
    <div className="space-y-6">
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Headline numbers">
        <Tile label="Money in" value={formatKes(m.revenue)} delta={m.change} sub={`${formatKes(m.previous)} in ${prev}`} />
        <Tile label="Customers who paid" value={nf(m.payers)} sub={`${nf(m.payments)} payments · ${formatKes(m.arpu)} each on average`} />
        <Tile
          label="New customers"
          value={nf(data.customers.new)}
          delta={data.customers.newPrevious ? Math.round(((data.customers.new - data.customers.newPrevious) / data.customers.newPrevious) * 1000) / 10 : null}
          sub={`${nf(data.customers.lost)} stopped paying · ${nf(data.customers.activeNow)} active now`}
        />
        <Tile
          label="Renewed on time"
          value={data.customers.renewalRate === null ? "—" : `${data.customers.renewalRate}%`}
          sub={data.customers.renewalsDue ? `of ${nf(data.customers.renewalsDue)} renewals due` : "No renewals were due"}
        />
      </section>

      <Card title="Money in over time" note={`Each bar is one ${data.range.bucket}.`}>
        {!hasMoney ? (
          <EmptyState title="No payments in these dates" description="Try a longer range, or clear the filters." />
        ) : (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.series} margin={{ left: 4, right: 8, top: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="bucket" tickFormatter={(d: string) => bucketLabel(d, data.range.bucket)} stroke="hsl(var(--muted-foreground))" fontSize={12} minTickGap={16} />
                <YAxis tickFormatter={shortKes} stroke="hsl(var(--muted-foreground))" fontSize={12} width={48} />
                <Tooltip
                  formatter={(v: number, k) => (k === "revenue" ? [formatKes(v), "Money in"] : [nf(v), "Payments"])}
                  labelFormatter={(d: string) => bucketLabel(d, data.range.bucket, true)}
                  contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))" }}
                />
                <Area type="monotone" dataKey="revenue" stroke="hsl(var(--chart-1))" fill="hsl(var(--chart-1))" fillOpacity={0.15} strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
        {hasMoney && (
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer font-medium text-muted-foreground">Show as a table</summary>
            <table className="mt-2 w-full text-left">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="py-1.5 font-medium">{data.range.bucket === "day" ? "Day" : data.range.bucket === "week" ? "Week of" : "Month"}</th>
                  <th className="py-1.5 text-right font-medium">Money in</th>
                  <th className="py-1.5 text-right font-medium">Payments</th>
                </tr>
              </thead>
              <tbody>
                {data.series.map((s) => (
                  <tr key={s.bucket} className="border-b border-border/60">
                    <td className="py-1.5">{bucketLabel(s.bucket, data.range.bucket, true)}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatKes(s.revenue)}</td>
                    <td className="py-1.5 text-right tabular-nums">{nf(s.payments)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="How customers paid">
          <Bars rows={data.byRail.map((r) => ({ label: railName(r.rail), value: r.revenue, note: `${nf(r.payments)} payments` }))} money />
        </Card>
        <Card title="Home and hotspot">
          <Bars
            rows={[
              { label: "Home internet (PPPoE)", value: m.home, note: "" },
              { label: "Hotspot", value: m.hotspot, note: "" },
            ]}
            money
          />
        </Card>
        <Card title="Packages that bring the most money">
          <Bars rows={data.byPlan.map((r) => ({ label: r.name, value: r.revenue, note: `${nf(r.payments)} payments` }))} money />
        </Card>
        <Card title="Money by site">
          <Bars rows={data.bySite.map((r) => ({ label: r.name, value: r.revenue, note: `${nf(r.payments)} payments` }))} money />
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Support">
          <Facts
            rows={[
              ["Tickets opened", nf(data.support.opened)],
              ["Tickets resolved", nf(data.support.resolved)],
              ["Average time to resolve", data.support.avgResolutionHours === null ? "—" : `${data.support.avgResolutionHours} hours`],
              ["Resolved within target", data.support.withinSla === null ? "—" : `${data.support.withinSla}%`],
              ["Customer rating", data.support.rating === null ? "No ratings yet" : `${data.support.rating} / 5 from ${nf(data.support.ratings)}`],
            ]}
          />
        </Card>
        <Card title="Network">
          <Facts
            rows={[
              ["Outages", nf(data.network.outages)],
              ["Time down in total", `${outageHours} hours`],
              ["Customers affected", nf(data.network.customersAffected)],
            ]}
          />
        </Card>
        <Card title="Where active customers live">
          <Bars rows={data.topAreas.map((a) => ({ label: a.area, value: a.customers, note: "" }))} />
        </Card>
      </div>

      <Insights filters={filters} />
    </div>
  );
}

/** Optional: an AI model reads these numbers (never customer details) and writes a short summary. */
function Insights({ filters }: { filters: ReportFilters }) {
  const { can } = useAdminPermissions();
  const ask = useMutation({ mutationFn: () => reportsApi.insights(filters) });
  if (!can("analytics.view")) return null;
  return (
    <Card title="Ask AI what stands out" note="Optional. Sends only these totals, never names or phone numbers, to the AI model set under AI assistant.">
      {ask.data ? (
        <div className="space-y-2">
          <div className="whitespace-pre-line text-[15px] leading-relaxed">{ask.data.text}</div>
          <p className="text-xs text-muted-foreground">Written by {ask.data.model}. Check important numbers above before acting on them.</p>
        </div>
      ) : (
        <Button variant="outline" onClick={() => ask.mutate()} disabled={ask.isPending}>
          <Sparkles className="mr-1.5 h-4 w-4" aria-hidden />
          {ask.isPending ? "Reading the numbers…" : "Summarise these numbers"}
        </Button>
      )}
      {ask.error && <p className="mt-2 text-sm text-danger">{errorMessage(ask.error)}</p>}
    </Card>
  );
}

function Tile({ label, value, sub, delta }: { label: string; value: string; sub?: string; delta?: number | null }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <div className="mt-1 flex items-baseline gap-2">
        <p className="text-2xl font-semibold tabular-nums">{value}</p>
        {delta !== undefined && delta !== null && (
          <span className={cn("inline-flex items-center text-sm font-semibold", delta >= 0 ? "text-success" : "text-danger")}>
            {delta >= 0 ? <ArrowUpRight className="h-4 w-4" aria-hidden /> : <ArrowDownRight className="h-4 w-4" aria-hidden />}
            {Math.abs(delta)}%<span className="sr-only">{delta >= 0 ? " up" : " down"}</span>
          </span>
        )}
      </div>
      {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function Card({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** Horizontal bars: easier to read than pie charts, and the labels fit. */
function Bars({ rows, money }: { rows: { label: string; value: number; note: string }[]; money?: boolean }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length || rows.every((r) => r.value === 0)) return <p className="text-sm text-muted-foreground">Nothing in these dates.</p>;
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate font-medium">{r.label}</span>
            <span className="shrink-0 tabular-nums">
              {money ? formatKes(r.value) : nf(r.value)}
              {r.note && <span className="ml-2 text-xs text-muted-foreground">{r.note}</span>}
            </span>
          </div>
          <div className="mt-1 h-2 rounded-full bg-muted" aria-hidden>
            <div className="h-2 rounded-full bg-[hsl(var(--chart-1))]" style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="divide-y divide-border text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3 py-2">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="font-semibold tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function FilterSelect({ label, value, onChange, options, all }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; all: string }) {
  return (
    <label className="flex items-center gap-2">
      <span className="font-medium">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-9 rounded-md border border-input bg-background px-2">
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function bucketLabel(d: string, bucket: BusinessReport["range"]["bucket"], long = false): string {
  const date = new Date(`${d}T00:00:00`);
  if (bucket === "month") return date.toLocaleDateString("en-KE", { month: long ? "long" : "short", year: "numeric" });
  const s = date.toLocaleDateString("en-KE", { day: "numeric", month: "short" });
  return bucket === "week" && long ? `Week of ${s}` : s;
}

function downloadCsv(r: BusinessReport) {
  const lines: (string | number)[][] = [
    ["NetPort business report", `${r.range.from} to ${r.range.to}`],
    [],
    ["Money in (KES)", r.money.revenue],
    ["Previous period (KES)", r.money.previous],
    ["Payments", r.money.payments],
    ["Customers who paid", r.money.payers],
    ["Average per customer (KES)", r.money.arpu],
    ["Home internet (KES)", r.money.home],
    ["Hotspot (KES)", r.money.hotspot],
    ["New customers", r.customers.new],
    ["Stopped paying", r.customers.lost],
    ["Active now", r.customers.activeNow],
    ["Renewed on time (%)", r.customers.renewalRate ?? ""],
    ["Tickets opened", r.support.opened],
    ["Tickets resolved", r.support.resolved],
    ["Average hours to resolve", r.support.avgResolutionHours ?? ""],
    ["Customer rating", r.support.rating ?? ""],
    ["Outages", r.network.outages],
    [],
    ["Period", "Money in (KES)", "Payments"],
    ...r.series.map((s) => [s.bucket, s.revenue, s.payments]),
    [],
    ["How paid", "Money in (KES)", "Payments"],
    ...r.byRail.map((x) => [railName(x.rail), x.revenue, x.payments]),
    [],
    ["Package", "Money in (KES)", "Payments"],
    ...r.byPlan.map((x) => [x.name, x.revenue, x.payments]),
    [],
    ["Site", "Money in (KES)", "Payments"],
    ...r.bySite.map((x) => [x.name, x.revenue, x.payments]),
  ];
  // Cells starting with = + - @ are prefixed so spreadsheets don't run them as formulas.
  const cell = (v: string | number) => {
    const s = String(v);
    const safe = /^[=+\-@]/.test(s) && typeof v === "string" ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const blob = new Blob([lines.map((l) => l.map(cell).join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `business-report-${r.range.from}-to-${r.range.to}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
