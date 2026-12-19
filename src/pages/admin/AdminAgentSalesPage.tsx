import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { DateRange, presetRange, type RangePreset } from "@/components/admin/reports/DateRange";
import { infraApi, type AgentSales } from "@/lib/infra-api";
import { errorMessage } from "@/lib/api";
import { formatKes } from "@/config/pricing";

const nf = (n: number) => n.toLocaleString("en-KE");

/** Hotspot → Agent sales: how many vouchers each agent got, sold and still holds, per package. */
export default function AdminAgentSalesPage() {
  const [preset, setPreset] = useState<RangePreset>("30d");
  const [range, setRange] = useState(presetRange("30d"));
  const { data, isLoading, error } = useQuery({ queryKey: ["agent-sales", range], queryFn: () => infraApi.agents(range), placeholderData: (p) => p });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Agent sales</h1>
          <p className="text-sm text-muted-foreground">Vouchers each agent took, how many their customers used, what they still hold, and what they paid you.</p>
        </div>
        <Link to="/admin/resellers" className="text-sm font-medium underline">Manage agents</Link>
      </header>

      <section className="rounded-xl border border-border bg-card p-4">
        <DateRange preset={preset} from={range.from} to={range.to} onChange={(v) => (setPreset(v.preset), setRange({ from: v.from, to: v.to }))} />
      </section>

      {error && <p className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{errorMessage(error)}</p>}
      {isLoading || !data ? <Skeleton className="h-96 w-full rounded-xl" /> : <Body data={data} />}
    </div>
  );
}

function Body({ data }: { data: AgentSales }) {
  const t = data.totals;
  if (!data.agents.length) return <EmptyState title="No agents yet" description="Add agents under Hotspot → Agents, then give them voucher batches to sell." />;
  return (
    <>
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile label="Vouchers given to agents" value={nf(t.given)} />
        <Tile label="Used by customers" value={nf(t.used)} sub={`${formatKes(t.usedValue)} at face value`} />
        <Tile label="Still unsold (now)" value={nf(t.unsold)} />
        <Tile label="Agents paid you" value={formatKes(t.paidToYou)} sub="Wallet purchases and sales in these dates" />
      </section>

      <section className="rounded-xl border border-border bg-card p-5">
        <h2 className="text-base font-semibold">Vouchers used by customers</h2>
        <p className="text-xs text-muted-foreground">All agents together. Each bar is one {data.range.bucket}.</p>
        <div className="mt-4 h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data.series} margin={{ left: 0, right: 8, top: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
              <XAxis dataKey="bucket" tickFormatter={(d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-KE", { day: "numeric", month: "short" })} fontSize={12} stroke="hsl(var(--muted-foreground))" minTickGap={16} />
              <YAxis allowDecimals={false} fontSize={12} stroke="hsl(var(--muted-foreground))" width={36} />
              <Tooltip formatter={(v: number) => [nf(v), "Used"]} contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))" }} />
              <Bar dataKey="used" fill="hsl(var(--chart-1))" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold">By agent</h2>
        <ul className="grid gap-4 lg:grid-cols-2">
          {data.agents.map((a) => (
            <li key={a.id} className="rounded-xl border border-border bg-card p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-lg font-semibold">{a.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {a.model === "consignment" ? "Pays after selling" : "Buys upfront"} · {a.status}
                    {a.lastSale && ` · last sale ${new Date(a.lastSale).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}`}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-lg font-semibold tabular-nums">{nf(a.used)}</p>
                  <p className="text-xs text-muted-foreground">used</p>
                </div>
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
                <div><dt className="text-muted-foreground">Given</dt><dd className="font-semibold tabular-nums">{nf(a.given)}</dd></div>
                <div><dt className="text-muted-foreground">Unsold now</dt><dd className="font-semibold tabular-nums">{nf(a.unsold)}{a.unsoldValue > 0 && <span className="block text-xs font-normal text-muted-foreground">{formatKes(a.unsoldValue)}</span>}</dd></div>
                <div><dt className="text-muted-foreground">Paid you</dt><dd className="font-semibold tabular-nums">{formatKes(a.paidToYou)}</dd></div>
              </dl>
              {a.packages.length > 0 && (
                <table className="mt-4 w-full text-sm">
                  <thead className="text-left text-muted-foreground">
                    <tr className="border-b border-border">
                      <th className="py-1.5 font-medium">Package</th>
                      <th className="py-1.5 text-right font-medium">Given</th>
                      <th className="py-1.5 text-right font-medium">Used</th>
                      <th className="py-1.5 text-right font-medium">Unsold</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.packages.map((p) => (
                      <tr key={p.planId ?? p.name} className="border-b border-border/60 last:border-0">
                        <td className="py-1.5">{p.name}</td>
                        <td className="py-1.5 text-right tabular-nums">{nf(p.given)}</td>
                        <td className="py-1.5 text-right tabular-nums">{nf(p.used)}</td>
                        <td className="py-1.5 text-right tabular-nums">{nf(p.unsold)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}
