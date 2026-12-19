import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, Clock, Download, FileText, Laptop, Loader2, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage } from "@/lib/api";
import { formatBytes, formatDuration, saveBlob, usageApi, type StatementFormat, type UsageGranularity, type UsageSession } from "@/lib/s9-api";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const DOWN = "hsl(var(--chart-1))";
const UP = "hsl(var(--chart-3))";
const NAIROBI: Intl.DateTimeFormatOptions = { timeZone: "Africa/Nairobi" };

const bucketLabel = (iso: string, g: UsageGranularity) =>
  new Date(iso).toLocaleDateString("en-KE", { ...NAIROBI, ...(g === "month" ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" }) });

const when = (iso: string) => new Date(iso).toLocaleString("en-KE", { ...NAIROBI, dateStyle: "medium", timeStyle: "short" });

const PERIODS = [
  { id: "30d", label: "Last 30 days", days: 30 },
  { id: "90d", label: "Last 3 months", days: 90 },
  { id: "365d", label: "Last 12 months", days: 365 },
] as const;

interface Props {
  /** "/me" for the subscriber, "/customers/:id" for staff. */
  base: string;
  /** File name stem for statements. */
  fileStem: string;
}

/** Usage chart, devices, sessions and statement export (§20). Same view for subscriber and staff. */
export function UsagePanel({ base, fileStem }: Props) {
  const client = useMemo(() => usageApi(base), [base]);
  const [granularity, setGranularity] = useState<UsageGranularity>("day");
  const [page, setPage] = useState(1);
  const [showTable, setShowTable] = useState(false);

  const chart = useQuery({ queryKey: ["usage-chart", base, granularity], queryFn: () => client.chart(granularity), placeholderData: keepPreviousData });
  const sessions = useQuery({ queryKey: ["usage-sessions", base, page], queryFn: () => client.sessions(page), placeholderData: keepPreviousData });

  const data = (chart.data?.buckets ?? []).map((b) => ({ ...b, label: bucketLabel(b.start, granularity) }));
  const total = data.reduce((s, b) => s + b.downloadBytes + b.uploadBytes, 0);

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Data used</h2>
            <p className="text-sm text-muted-foreground">
              {chart.isLoading ? "…" : `${formatBytes(total)} in this period`} · approximate, from your router's reports
            </p>
          </div>
          <div className="flex items-center gap-2">
            <ToggleGroup type="single" value={granularity} onValueChange={(v) => v && setGranularity(v as UsageGranularity)} aria-label="Group by">
              <ToggleGroupItem value="day" className="h-9 px-3 text-xs">Days</ToggleGroupItem>
              <ToggleGroupItem value="week" className="h-9 px-3 text-xs">Weeks</ToggleGroupItem>
              <ToggleGroupItem value="month" className="h-9 px-3 text-xs">Months</ToggleGroupItem>
            </ToggleGroup>
            <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={showTable ? "Show chart" : "Show as table"} onClick={() => setShowTable((v) => !v)}>
              {showTable ? <Activity className="h-4 w-4" /> : <Table2 className="h-4 w-4" />}
            </Button>
          </div>
        </div>

        <div className="mt-3 flex items-center gap-4 text-xs text-muted-foreground" aria-hidden={showTable}>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: DOWN }} />Download</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: UP }} />Upload</span>
        </div>

        {chart.isLoading ? (
          <Skeleton className="mt-4 h-56 w-full rounded-lg" />
        ) : chart.error ? (
          <Alert variant="destructive" className="mt-4"><AlertDescription>{errorMessage(chart.error, "Couldn't load usage.")}</AlertDescription></Alert>
        ) : showTable ? (
          <div className="mt-4 max-h-72 overflow-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted/60 text-left text-xs text-muted-foreground">
                <tr><th className="px-3 py-2 font-medium">Period</th><th className="px-3 py-2 text-right font-medium">Download</th><th className="px-3 py-2 text-right font-medium">Upload</th><th className="px-3 py-2 text-right font-medium">Online</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {[...data].reverse().map((b) => (
                  <tr key={b.start}><td className="px-3 py-2">{b.label}</td><td className="px-3 py-2 text-right num">{formatBytes(b.downloadBytes)}</td><td className="px-3 py-2 text-right num">{formatBytes(b.uploadBytes)}</td><td className="px-3 py-2 text-right num">{formatDuration(b.seconds)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="mt-4 h-56" role="img" aria-label={`Data used per ${granularity}: ${formatBytes(total)} in total`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap={granularity === "day" ? 2 : 6}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="label" stroke="hsl(var(--muted-foreground))" fontSize={11} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={16} />
                <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => formatBytes(v)} />
                <Tooltip
                  cursor={{ fill: "hsl(var(--muted) / 0.5)" }}
                  contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: "12px", fontSize: "12px" }}
                  formatter={(v: number, name: string) => [formatBytes(v), name]}
                />
                <Bar dataKey="downloadBytes" name="Download" stackId="u" fill={DOWN} stroke="hsl(var(--card))" strokeWidth={1} />
                <Bar dataKey="uploadBytes" name="Upload" stackId="u" fill={UP} stroke="hsl(var(--card))" strokeWidth={1} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}

        {chart.data && (chart.data.devices.length > 0 || chart.data.topHours.length > 0) && (
          <div className="mt-5 grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-medium"><Laptop className="h-4 w-4 text-muted-foreground" />Devices (30 days)</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {chart.data.devices.slice(0, 5).map((d) => (
                  <li key={d.device} className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs">{d.device}</span>
                    <span className="num text-muted-foreground">{formatBytes(d.bytes)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-medium"><Clock className="h-4 w-4 text-muted-foreground" />Busiest hours</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {chart.data.topHours.map((h) => (
                  <li key={h.hour} className="flex items-center justify-between gap-2">
                    <span>{String(h.hour).padStart(2, "0")}:00 – {String((h.hour + 1) % 24).padStart(2, "0")}:00</span>
                    <span className="num text-muted-foreground">{formatBytes(h.bytes)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      <StatementCard client={client} fileStem={fileStem} />

      <section className="rounded-xl border border-border bg-card shadow-xs">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 className="text-lg font-semibold">Sessions</h2>
          {sessions.isFetching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />}
        </div>
        {sessions.isLoading ? (
          <div className="space-y-2 p-4">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>
        ) : sessions.error ? (
          <div className="p-4"><Alert variant="destructive"><AlertDescription>{errorMessage(sessions.error, "Couldn't load sessions.")}</AlertDescription></Alert></div>
        ) : !sessions.data?.data.length ? (
          <EmptyState icon={Activity} title="No sessions yet" description="Each time the router connects, the session shows up here." className="m-4 border-0" />
        ) : (
          <>
            <ul className="divide-y divide-border">
              {sessions.data.data.map((s) => <SessionRow key={s.id} s={s} />)}
            </ul>
            {(page > 1 || sessions.data.meta.hasMore) && (
              <div className="flex items-center justify-between border-t border-border px-5 py-3 text-sm">
                <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>Newer</Button>
                <span className="text-muted-foreground">Page {page}</span>
                <Button variant="outline" size="sm" disabled={!sessions.data.meta.hasMore} onClick={() => setPage((p) => p + 1)}>Older</Button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function SessionRow({ s }: { s: UsageSession }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {when(s.startedAt)}
          {s.live && <span className="ml-2 rounded-full bg-success/15 px-2 py-0.5 text-xs font-medium text-success">Online now</span>}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {formatDuration(s.durationSeconds)}
          {s.endedAt && s.disconnectReason ? ` · ${s.disconnectReason}` : ""}
          {s.device ? ` · ${s.device}` : ""}
        </p>
      </div>
      <div className="text-right text-xs">
        <p className="num"><span className="text-muted-foreground">↓</span> {formatBytes(s.downloadBytes)}</p>
        <p className="num text-muted-foreground">↑ {formatBytes(s.uploadBytes)}</p>
      </div>
    </li>
  );
}

function StatementCard({ client, fileStem }: { client: ReturnType<typeof usageApi>; fileStem: string }) {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["id"]>("30d");
  const [busy, setBusy] = useState<StatementFormat | null>(null);

  const download = async (format: StatementFormat) => {
    const days = PERIODS.find((p) => p.id === period)!.days;
    const to = new Date();
    const from = new Date(to.getTime() - days * 86_400_000);
    setBusy(format);
    try {
      const blob = await client.statement(from.toISOString(), to.toISOString(), format);
      saveBlob(`${fileStem}-statement-${to.toISOString().slice(0, 10)}.${format}`, blob);
    } catch (err) {
      toast({ title: "Couldn't create the statement", description: errorMessage(err), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><FileText className="h-5 w-5" /></span>
        <div>
          <h2 className="font-semibold">Statement</h2>
          <p className="text-sm text-muted-foreground">Payments and sessions for a period, as PDF or spreadsheet.</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={period} onValueChange={(v) => setPeriod(v as typeof period)}>
          <SelectTrigger className="h-10 w-40" aria-label="Period"><SelectValue /></SelectTrigger>
          <SelectContent>{PERIODS.map((p) => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button variant="outline" className="h-10" disabled={!!busy} onClick={() => download("pdf")}>
          {busy === "pdf" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}PDF
        </Button>
        <Button variant="ghost" className={cn("h-10")} disabled={!!busy} onClick={() => download("csv")}>
          {busy === "csv" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}CSV
        </Button>
      </div>
    </section>
  );
}
