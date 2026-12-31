import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { adminApi } from "@/lib/admin-api";

const CHART = ["hsl(var(--chart-1))", "hsl(var(--chart-2))", "hsl(var(--chart-3))", "hsl(var(--chart-4))"];

/** Below the fold on the Overview: six-month revenue, plan mix, renewal and churn (analytics.view). */
export function TrendsSection() {
  const { data } = useQuery({ queryKey: ["admin", "kpis"], queryFn: adminApi.kpis, staleTime: 5 * 60_000 });
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold tracking-tight">Trends</h2>
      <section className="grid gap-4 lg:grid-cols-3">
        <article className="rounded-xl border border-border bg-card p-5 shadow-xs lg:col-span-2">
          <div className="mb-4">
            <h2 className="text-lg font-semibold">Revenue trend</h2>
            <p className="text-xs text-muted-foreground">Last 6 months · KES</p>
          </div>
          <div className="h-72 w-full">
            {data && (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data.revenueSeries}>
                  <defs>
                    <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="hsl(var(--chart-1))" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="hsl(var(--chart-1))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="month" stroke="hsl(var(--muted-foreground))" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis
                    stroke="hsl(var(--muted-foreground))"
                    fontSize={12}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "hsl(var(--popover))",
                      border: "1px solid hsl(var(--border))",
                      borderRadius: "10px",
                      fontSize: "12px",
                    }}
                    formatter={(v: number) => [`KES ${v.toLocaleString("en-KE")}`, "Revenue"]}
                  />
                  <Area type="monotone" dataKey="revenue" stroke="hsl(var(--chart-1))" strokeWidth={2} fill="url(#rev)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </article>

        <article className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <h2 className="text-lg font-semibold">Plan mix</h2>
          <p className="text-xs text-muted-foreground">Customers by active plan</p>
          <div className="h-72 w-full">
            {data && data.planDistribution.length === 0 && (
              <p className="grid h-full place-items-center text-sm text-muted-foreground">No active subscriptions yet.</p>
            )}
            {data && data.planDistribution.length > 0 && (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.planDistribution}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={50}
                    outerRadius={90}
                    paddingAngle={3}
                  >
                    {data.planDistribution.map((_, i) => (
                      <Cell key={i} fill={CHART[i % CHART.length]} />
                    ))}
                  </Pie>
                  <Legend wrapperStyle={{ fontSize: "12px" }} />
                  <Tooltip
                    contentStyle={{
                      background: "hsl(var(--popover))",
                      border: "1px solid hsl(var(--border))",
                      borderRadius: "10px",
                      fontSize: "12px",
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </article>
      </section>

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <p className="text-xs text-muted-foreground">Renewal rate</p>
          <p className="mt-2 text-3xl font-semibold num">
            {data?.renewalRate != null ? `${data.renewalRate}%` : "—"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Renewal invoices due in the last 30 days that were paid (from analytics).
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <p className="text-xs text-muted-foreground">Churn rate</p>
          <p className="mt-2 text-3xl font-semibold num">
            {data?.churnRate != null ? `${data.churnRate}%` : "—"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Last 30 days (from analytics).</p>
        </div>
      </section>
    </div>
  );
}
