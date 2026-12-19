import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, FileCheck2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { downloadText, errorMessage } from "@/lib/api";
import { formatCurrency, formatDate } from "@/lib/format";
import { complianceApi, type ComplianceSection } from "@/lib/operations-api";

const lastMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const hours = (h: number | null) => (h == null ? "—" : h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`);
const duration = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

/**
 * Monthly compliance pack (MASTER_PLAN §8.2): outages, complaints and how fast they were resolved,
 * and what customers were given, in the ISP's own time zone, downloadable per section as CSV.
 */
export default function AdminCompliancePage() {
  const [month, setMonth] = useState(lastMonth);
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const report = useQuery({ queryKey: ["admin", "compliance", month], queryFn: () => complianceApi.report(month), enabled: valid });
  const csv = useMutation({
    mutationFn: async (section: ComplianceSection) => ({ section, text: await complianceApi.csv(month, section) }),
    onSuccess: ({ section, text }) => downloadText(`compliance-${month}-${section}.csv`, text),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const r = report.data;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Compliance report</h1>
          <p className="text-sm text-muted-foreground">Outages, complaints and compensation for one month: what a regulator or an auditor asks for.</p>
        </div>
        <div className="flex items-end gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="cmp-month">Month</Label>
            <Input id="cmp-month" type="month" value={month} max={new Date().toISOString().slice(0, 7)} onChange={(e) => setMonth(e.target.value)} className="w-44" />
          </div>
        </div>
      </header>

      {!valid ? (
        <p className="text-sm text-muted-foreground">Pick a month.</p>
      ) : report.isLoading ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : report.isError ? (
        <p className="text-sm text-danger">{errorMessage(report.error)}</p>
      ) : !r ? null : (
        <>
          <p className="text-xs text-muted-foreground">
            {formatDate(r.from)} to {formatDate(new Date(new Date(r.to).getTime() - 1).toISOString())}, {r.timezone} time.
          </p>
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Summary">
            <Stat label="Outages affecting customers" value={`${r.summary.customerAffectingOutages}`} hint={`${duration(r.summary.outageMinutes)} in total, ${r.summary.customersAffected.toLocaleString()} customers`} />
            <Stat label="Complaints" value={`${r.summary.complaints}`} hint={`${r.summary.complaintsResolved} resolved`} />
            <Stat label="Resolved within target" value={r.summary.resolvedWithinSlaPct == null ? "—" : `${r.summary.resolvedWithinSlaPct}%`} hint={`median ${hours(r.summary.medianResolutionHours)}, 90% within ${hours(r.summary.p90ResolutionHours)}`} />
            <Stat label="Compensation" value={formatCurrency(r.summary.compensationValue)} hint={`${r.summary.customersCompensated.toLocaleString()} customers, ${r.summary.compensationRuns} runs`} />
          </section>

          <Section title="Outages" onCsv={() => csv.mutate("incidents")} busy={csv.isPending} empty={r.incidents.length === 0}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Outage</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead className="text-right">Duration</TableHead>
                  <TableHead className="text-right">Affected</TableHead>
                  <TableHead className="hidden md:table-cell">Cause</TableHead>
                  <TableHead className="text-right">Compensated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.incidents.map((i) => (
                  <TableRow key={i.ref}>
                    <TableCell>
                      <p className="font-medium">{i.title}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {i.ref}
                        {i.site ? ` · ${i.site}` : ""}
                        {i.forceMajeure ? " · force majeure" : ""}
                      </p>
                    </TableCell>
                    <TableCell className="text-sm">{formatDate(i.startedAt, { dateStyle: "medium", timeStyle: "short" })}</TableCell>
                    <TableCell className="text-right tabular-nums">{duration(i.durationMinutes)}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.affectedCustomers.toLocaleString()}</TableCell>
                    <TableCell className="hidden max-w-xs truncate text-sm md:table-cell">{i.rootCause ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.compensatedCustomers ? `${i.compensatedCustomers} · ${formatCurrency(i.compensationValue)}` : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>

          <Section title="Complaints by category" onCsv={() => csv.mutate("complaints")} busy={csv.isPending} empty={r.complaints.length === 0} csvLabel="Download all complaints">
            <ul className="divide-y divide-border">
              {r.complaintsByCategory.map((c) => (
                <li key={c.category} className="flex justify-between px-4 py-2 text-sm">
                  <span>{c.category}</span>
                  <span className="tabular-nums">{c.count}</span>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Compensation given" onCsv={() => csv.mutate("compensation")} busy={csv.isPending} empty={r.compensation.length === 0}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Run</TableHead>
                  <TableHead className="text-right">Customers</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                  <TableHead className="hidden md:table-cell">Approved by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.compensation.map((c) => (
                  <TableRow key={c.ref}>
                    <TableCell>
                      <p className="font-medium">{c.title}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {c.ref}
                        {c.incidentRef ? ` · ${c.incidentRef}` : ""}
                      </p>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.customers.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCurrency(c.value)}</TableCell>
                    <TableCell className="hidden text-sm md:table-cell">{c.approvedBy ?? "Within limit"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function Section({ title, onCsv, busy, empty, children, csvLabel = "CSV" }: { title: string; onCsv: () => void; busy: boolean; empty: boolean; children: React.ReactNode; csvLabel?: string }) {
  return (
    <section className="space-y-2" aria-label={title}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{title}</h2>
        <Button variant="outline" size="sm" onClick={onCsv} disabled={busy}>
          <Download className="mr-1 h-4 w-4" /> {csvLabel}
        </Button>
      </div>
      {empty ? <EmptyState icon={FileCheck2} title="None this month" /> : <div className="overflow-x-auto rounded-xl border border-border">{children}</div>}
    </section>
  );
}
