import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { AGE_LABEL, businessApi, STEP_LABEL, type BusinessOverview } from "@/lib/business-api";
import { errorMessage } from "@/lib/api";
import { formatKes } from "@/lib/platform-types";

const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
/** Costs are small: show cents when there are any. */
const money = (n: number) => `KES ${n.toLocaleString("en-KE", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
const isps = (n: number) => `${n.toLocaleString("en-KE")} ISP${n === 1 ? "" : "s"}`;

/** How NetPort is doing as a business. Every income figure is a sum of NetPort's own invoices. */
export default function PlatformBusinessPage() {
  const q = useQuery({ queryKey: ["plat", "business"], queryFn: businessApi.overview, staleTime: 5 * 60_000 });
  const d = q.data;
  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Business</h1>
        <p className="text-sm text-muted-foreground">Income, new ISPs, costs and unpaid bills. Counted from your own invoices and daily totals.</p>
      </header>
      {q.isLoading ? (
        <div className="space-y-4"><Skeleton className="h-72 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>
      ) : !d ? (
        <EmptyState title="Could not load the figures" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <>
          <Recurring r={d.recurring} />
          <div className="grid gap-5 xl:grid-cols-2">
            <Trials t={d.trials} />
            <Unpaid u={d.unpaid} />
          </div>
          <Costs c={d.costs} />
          <div className="grid gap-5 xl:grid-cols-2">
            <Usage u={d.usage} />
            <Leaving l={d.leaving} />
          </div>
          <Cohorts rows={d.cohorts} last={d.recurring.lastCompleteMonth} />
        </>
      )}
    </div>
  );
}

function Card({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 space-y-3 rounded-xl border border-border/60 bg-card p-4">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  );
}

const Isp = ({ id, name }: { id: string; name: string }) => <Link to={`/platform/tenants/${id}`} className="break-words font-medium hover:underline">{name}</Link>;
const Little = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>{head.map((h, i) => <th key={h} scope="col" className={`px-2 py-1.5 font-medium ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, k) => (
            <tr key={k} className="border-t border-border/60">{r.map((c, i) => <td key={i} className={`px-2 py-1.5 ${i ? "num whitespace-nowrap text-right" : ""}`}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const SERIES = [
  { key: "new", name: "New", color: "hsl(var(--chart-3))" },
  { key: "grown", name: "Grown", color: "hsl(var(--chart-1))" },
  { key: "shrunk", name: "Shrunk", color: "hsl(var(--chart-2))" },
  { key: "lost", name: "Lost", color: "hsl(var(--chart-4))" },
];

function Recurring({ r }: { r: BusinessOverview["recurring"] }) {
  const done = r.months.filter((m) => m.complete);
  const last = done[done.length - 1];
  const i = r.invoices;
  return (
    <Card title="Monthly income from ISPs" note="By the month the bill is for. An ISP is billed after its month ends, so the latest months are not finished. A first bill is often for part of a month, so growth right after can just be the first full month.">
      {!last ? (
        <Little>Too little data: no month is finished yet. This fills in once every ISP's bill for a month is made.</Little>
      ) : (
        <>
          <p>
            <span className="num text-3xl font-semibold">{formatKes(last.endKes)}</span>{" "}
            <span className="text-sm text-muted-foreground">in {monthName(last.month)}, from {isps(last.paying)}</span>
          </p>
          {done.length < 2 ? (
            <Little>Too little data to show a change: only one finished month.</Little>
          ) : (
            <div className="h-64 w-full" role="img" aria-label="Change in monthly income. The same numbers are in the table below.">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={done.map((m) => ({ month: monthName(m.month), new: m.newKes, grown: m.grownKes, shrunk: -m.shrunkKes, lost: -m.lostKes }))} stackOffset="sign" margin={{ left: -8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="month" stroke="hsl(var(--muted-foreground))" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis stroke="hsl(var(--muted-foreground))" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : String(v))} />
                  <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" />
                  <Tooltip
                    cursor={{ fill: "hsl(var(--muted))", opacity: 0.4 }}
                    contentStyle={{ background: "hsl(var(--popover))", color: "hsl(var(--popover-foreground))", border: "1px solid hsl(var(--border))", borderRadius: "10px", fontSize: "12px" }}
                    formatter={(v: number, name: string) => [formatKes(Math.abs(v)), name]}
                  />
                  <Legend wrapperStyle={{ fontSize: "12px" }} />
                  {SERIES.map((s) => <Bar key={s.key} dataKey={s.key} name={s.name} stackId="a" fill={s.color} maxBarSize={36} />)}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </>
      )}
      {r.months.length > 0 && (
        <Table
          head={["Month", "Before", "New", "Grown", "Shrunk", "Lost", "Income"]}
          rows={[...r.months].reverse().map((m) =>
            m.complete
              ? [monthName(m.month), formatKes(m.startKes), formatKes(m.newKes), formatKes(m.grownKes), formatKes(m.shrunkKes), formatKes(m.lostKes), <strong key="e">{formatKes(m.endKes)}</strong>]
              : [`${monthName(m.month)} (not finished)`, "", "", "", "", "", `${formatKes(m.endKes)} so far`],
          )}
        />
      )}
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">How this agrees with your invoices</summary>
        <dl className="mt-2 max-w-md space-y-1">
          {[
            ["Monthly bills", i.monthlyKes],
            ["Paid-ahead bills", i.paidAheadKes],
            ["Other bills", i.otherKes],
            ["All invoices that are not cancelled", i.totalKes],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3"><dt>{k}</dt><dd className="num">{formatKes(Number(v))}</dd></div>
          ))}
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">
          Monthly income counts a bill at its full value: {formatKes(i.paidAheadUsedKes)} that ISPs had paid ahead was taken off their monthly bills and is added back. {formatKes(i.draftKes)} of the total is still in draft.
        </p>
      </details>
    </Card>
  );
}

function Trials({ t }: { t: BusinessOverview["trials"] }) {
  const all = t.steps[0]?.isps ?? 0;
  return (
    <Card title="From sign-up to paying" note="ISPs that joined in the last 12 months, and the first step they did not do.">
      {all === 0 ? (
        <Little>No ISP joined in the last 12 months.</Little>
      ) : (
        <>
          <ol className="space-y-2">
            {t.steps.map((s) => (
              <li key={s.step} className="text-sm">
                <div className="flex justify-between gap-2">
                  <span>{STEP_LABEL[s.step]}</span>
                  <span className="num">{s.isps}{s.stoppedBefore > 0 && <span className="text-warning"> · {s.stoppedBefore} stopped before this</span>}</span>
                </div>
                <div className="mt-1 h-2 rounded-full bg-muted" aria-hidden><div className="h-2 rounded-full bg-primary" style={{ width: `${(s.isps / all) * 100}%` }} /></div>
              </li>
            ))}
          </ol>
          {all < 10 && <Little>Only {isps(all)}: too few to draw conclusions.</Little>}
          <p className="text-xs text-muted-foreground">
            {t.starting > 0 ? `${isps(t.starting)} joined less than ${t.settlingDays} days ago and ${t.starting === 1 ? "is" : "are"} still starting. ` : ""}
            {t.erased > 0 ? `${isps(t.erased)} had all data removed and cannot be counted.` : ""}
          </p>
          {t.stuck.length > 0 && <Table head={["Stuck ISP", "Next step", "Joined"]} rows={t.stuck.map((s) => [<Isp key="n" id={s.tenantId} name={s.name} />, STEP_LABEL[s.next], `${s.days} days ago`])} />}
        </>
      )}
    </Card>
  );
}

function Unpaid({ u }: { u: BusinessOverview["unpaid"] }) {
  return (
    <Card title="Unpaid bills" note="By how many days late they are.">
      {u.totalKes === 0 ? (
        <Little>Nothing is unpaid.</Little>
      ) : (
        <>
          <p className="num text-2xl font-semibold">{formatKes(u.totalKes)}</p>
          <Table head={["Age", "Bills", "Amount"]} rows={u.ages.map((a) => [AGE_LABEL[a.age], a.bills, formatKes(a.kes)])} />
          {u.late.length > 0 && <Table head={["Late ISP", "Days late", "Amount"]} rows={u.late.map((l) => [<Isp key="n" id={l.tenantId} name={l.name} />, l.days, formatKes(l.kes)])} />}
        </>
      )}
    </Card>
  );
}

function Costs({ c }: { c: BusinessOverview["costs"] }) {
  return (
    <Card
      title="Income against cost, per ISP"
      note={`Each ISP's latest monthly bill, and what its messages and AI earned and cost in the same days. AI cost is in dollars, counted at KES ${c.kesPerUsd}. Lowest first.`}
    >
      {c.isps.length === 0 ? (
        <Little>Too little data: no ISP has a monthly bill from the last three months.</Little>
      ) : (
        <>
          <Table
            head={["ISP", "Plan", "SMS in", "AI in", "SMS cost", "AI cost", "Left over"]}
            rows={[
              ...c.isps.map((x) => [
                <span key="n"><Isp id={x.tenantId} name={x.name} />{x.period && <span className="block text-xs text-muted-foreground">{x.period}</span>}</span>,
                money(x.income.billKes), money(x.income.smsKes), money(x.income.aiKes),
                <span key="c">{money(x.cost.smsKes)}{x.smsCostUnknown > 0 && <span className="block text-xs text-warning">{x.smsCostUnknown} of {x.smsSent} unknown</span>}</span>,
                money(x.cost.aiKes),
                <strong key="l" className={x.leftKes < 0 ? "text-danger" : undefined}>{money(x.leftKes)}</strong>,
              ]),
              ["All", "", "", "", "", money(c.totals.costKes), <strong key="t">{money(c.totals.leftKes)}</strong>],
            ]}
          />
          <p className="text-xs text-muted-foreground">
            Not included: the cost of servers and of WhatsApp messages, because neither is recorded{c.totals.whatsappMessages > 0 ? ` (${c.totals.whatsappMessages.toLocaleString("en-KE")} WhatsApp messages in these days)` : ""}.
            {c.totals.smsCostUnknown > 0 ? ` ${c.totals.smsCostUnknown.toLocaleString("en-KE")} SMS have no recorded cost, so the real cost is higher.` : ""}
          </p>
        </>
      )}
    </Card>
  );
}

function Usage({ u }: { u: BusinessOverview["usage"] }) {
  return (
    <Card title="Close to a limit, or shrinking" note="From last night's counts. Shrinking means at least a tenth fewer active customers than a month ago.">
      {u.nearLimit.length > 0 ? (
        <Table head={["ISP", "Limit", "Used"]} rows={u.nearLimit.map((n) => [<Isp key="n" id={n.tenantId} name={n.name} />, n.what, `${n.used.toLocaleString("en-KE")} of ${n.limit.toLocaleString("en-KE")}`])} />
      ) : (
        <Little>No ISP is close to a plan limit.</Little>
      )}
      {u.falling.length > 0 ? (
        <Table head={["ISP", "A month ago", "Now", "Change"]} rows={u.falling.map((f) => [<Isp key="n" id={f.tenantId} name={f.name} />, f.before, f.now, `${f.percent}%`])} />
      ) : (
        <Little>No ISP is shrinking.</Little>
      )}
      {(u.noCounts > 0 || u.tooNew > 0) && (
        <p className="text-xs text-muted-foreground">
          {u.noCounts > 0 ? `${isps(u.noCounts)} without recent counts. ` : ""}
          {u.tooNew > 0 ? `${isps(u.tooNew)} without counts from a month ago, so no change can be shown.` : ""}
        </p>
      )}
    </Card>
  );
}

function Leaving({ l }: { l: BusinessOverview["leaving"] }) {
  return (
    <Card title="ISPs that left" note="NetPort does not ask ISPs why they leave. What is shown is the reason of their last pause, when there is one.">
      {l.left === 0 ? (
        <Little>No ISP has left.</Little>
      ) : (
        <Table head={["Reason of the last pause", "ISPs"]} rows={[...l.pauseReasons.map((r) => [r.reason, r.isps]), ...(l.notRecorded ? [["Not recorded", l.notRecorded]] : [])]} />
      )}
    </Card>
  );
}

function Cohorts({ rows, last }: { rows: BusinessOverview["cohorts"]; last: string }) {
  return (
    <Card title="Income by month of joining" note={`Everything billed monthly so far, by when the ISP joined. "Still paying" is ${monthName(last)}, the last finished month.`}>
      {rows.length === 0 ? (
        <Little>No ISPs yet.</Little>
      ) : (
        <Table head={["Joined", "ISPs", "Still paying", `In ${monthName(last)}`, "All months"]} rows={rows.map((r) => [monthName(r.month), r.isps, r.month > last ? "too new" : r.stillPaying, formatKes(r.lastMonthKes), formatKes(r.kes)])} />
      )}
    </Card>
  );
}
