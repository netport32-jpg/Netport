import { GuideLink } from "@/components/admin/settings/SectionHeader";
import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Activity, CalendarRange, ChevronLeft, ChevronRight, Download, Search } from "lucide-react";
import { advancedApi } from "@/lib/advanced-api";
import { errorMessage } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { formatDate, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { RANGE_PRESETS, rangeFor, type RangePreset } from "@/lib/time-range";

const PAGE_SIZE = 25;

export default function AdminAuditPage() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const [actorId, setActorId] = useState<string>("all");
  const [targetType, setTargetType] = useState("");
  const [preset, setPreset] = useState<RangePreset>("all");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");

  const { data: staff } = useQuery({
    queryKey: ["adv", "staff"],
    queryFn: () => advancedApi.listStaff(),
  });

  const { data, isLoading, error } = useQuery({
    queryKey: ["adv", "audit", { page, action, actorId, targetType, preset, customFrom, customTo }],
    // The window is worked out when the query runs, so "Last hour" means the hour before this fetch.
    queryFn: () =>
      advancedApi.pageAudit({
        page,
        limit: PAGE_SIZE,
        action: action.trim() || undefined,
        actorId: actorId === "all" ? undefined : actorId,
        targetType: targetType.trim() || undefined,
        ...rangeFor(preset, { from: customFrom, to: customTo }),
      }),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;

  const isFailure = (actionName: string, metadata?: Record<string, unknown>) =>
    /\.(fail|failed|error|denied)$/i.test(actionName) || metadata?.success === false;

  const exportCsv = () => {
    const csvRows = [
      ["When", "Actor", "Actor type", "Action", "Target type", "Target ID", "Status", "Metadata"],
      ...rows.map((l) => [
        new Date(l.createdAt).toISOString(),
        l.actorName,
        l.actorType,
        l.action,
        l.targetType,
        l.targetId,
        isFailure(l.action, l.metadata) ? "failure" : "success",
        JSON.stringify(l.metadata ?? {}),
      ]),
    ];
    const csv = csvRows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
          <GuideLink guide="activityLog" about="Audit log" />
          <p className="text-sm text-muted-foreground">
            Privileged staff actions — refunds, suspensions, settings, role changes.
            {meta ? (
              <>
                {" "}
                <span className="num text-foreground/80">{meta.total}</span> entries
              </>
            ) : null}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={!rows.length}>
          <Download className="h-4 w-4" /> Export page CSV
        </Button>
      </header>

      <section className="rounded-xl border border-border bg-card p-4 shadow-xs">
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Action prefix e.g. payment."
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setPage(1);
              }}
              className="pl-9 font-mono text-sm"
            />
          </div>
          <Select
            value={actorId}
            onValueChange={(v) => {
              setActorId(v);
              setPage(1);
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Staff member" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All actors</SelectItem>
              {(staff ?? []).map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.fullName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            placeholder="Target type e.g. customer"
            value={targetType}
            onChange={(e) => {
              setTargetType(e.target.value);
              setPage(1);
            }}
            className="font-mono text-sm"
          />
          <Select
            value={preset}
            onValueChange={(v) => {
              setPreset(v as RangePreset);
              setPage(1);
            }}
          >
            <SelectTrigger aria-label="Time range">
              <CalendarRange className="h-4 w-4 text-muted-foreground" />
              <SelectValue placeholder="Time range" />
            </SelectTrigger>
            <SelectContent>
              {RANGE_PRESETS.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {r.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {preset === "custom" && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2">
              <span className="text-muted-foreground">From</span>
              <Input
                type="date"
                value={customFrom}
                max={customTo || undefined}
                onChange={(e) => {
                  setCustomFrom(e.target.value);
                  setPage(1);
                }}
                className="w-auto"
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="text-muted-foreground">To</span>
              <Input
                type="date"
                value={customTo}
                min={customFrom || undefined}
                onChange={(e) => {
                  setCustomTo(e.target.value);
                  setPage(1);
                }}
                className="w-auto"
              />
            </label>
            <span className="text-xs text-muted-foreground">Both days are included.</span>
          </div>
        )}
      </section>

      {error && (
        <div className="rounded-xl border border-danger/40 bg-danger-soft p-4 text-sm text-danger">
          {errorMessage(error)}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">When</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Actor</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Action</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Target</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Status</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Metadata</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 8 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={6}>
                    <Skeleton className="h-8 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="p-0">
                  <EmptyState
                    icon={Activity}
                    title="No audit entries"
                    description="Privileged actions will appear here as staff work the queues."
                  />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((l) => {
                const failed = isFailure(l.action, l.metadata);
                return (
                  <TableRow key={l.id} className="hover:bg-accent/50">
                    <TableCell className="text-xs text-muted-foreground num" title={formatDate(l.createdAt, { dateStyle: "full", timeStyle: "medium" })}>
                      {relativeTime(l.createdAt)}
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="flex items-center gap-2">
                        <Activity className="h-3 w-3 text-muted-foreground" />
                        <span>{l.actorName}</span>
                        <Badge variant="outline" className="text-[9px] capitalize">
                          {l.actorType}
                        </Badge>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="font-mono text-[10px]">
                        {l.action}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">
                      <span className="text-muted-foreground">{l.targetType}:</span>{" "}
                      <span className="font-mono">{l.targetId}</span>
                    </TableCell>
                    <TableCell>
                      <span
                        className={cn(
                          "inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium",
                          failed ? "bg-danger-soft text-danger" : "bg-success-soft text-success",
                        )}
                      >
                        {failed ? "failure" : "success"}
                      </span>
                    </TableCell>
                    <TableCell className="max-w-[200px] truncate text-[10px] text-muted-foreground font-mono">
                      {l.metadata ? JSON.stringify(l.metadata) : "—"}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {meta && meta.total > 0 && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            Showing {(meta.page - 1) * meta.limit + 1}–{Math.min(meta.page * meta.limit, meta.total)} of{" "}
            <span className="num">{meta.total}</span>
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={meta.page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="h-4 w-4" /> Prev
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!meta.hasMore}
              onClick={() => setPage((p) => p + 1)}
            >
              Next <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
