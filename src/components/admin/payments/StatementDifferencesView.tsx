import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { errorMessage } from "@/lib/api";
import { formatCurrency, formatDate } from "@/lib/format";
import { statementsApi } from "@/lib/statements-api";
import { cn } from "@/lib/utils";

/** With cents when there are any: a difference of half a shilling must not read as none. */
const kes = (n: number) => (Number.isInteger(n) ? formatCurrency(n) : `KES ${n.toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const when = (d: string | null) => (d ? formatDate(d, { dateStyle: "medium", timeStyle: "short" }) : "No date");

/** Where a statement and NetPort do not agree, as things are now. */
export function StatementDifferencesView({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["admin", "statements", "differences", id], queryFn: () => statementsApi.differences(id) });
  if (q.isLoading) return <Skeleton className="h-40 w-full" />;
  if (!q.data) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-danger">{errorMessage(q.error)}</p>
        <Button size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button>
      </div>
    );
  }
  const d = q.data;
  const clean = !d.notInStatement.total && !d.notInNetport.total && !d.differentAmount.total;
  return (
    <div className="space-y-5">
      {!d.accountKnown && <p className="text-xs text-muted-foreground">We do not know which Paybill or Till this statement is for, so payments to all of them are compared.</p>}
      {clean && (
        <p className="flex items-center gap-2 rounded-lg border border-border bg-success-soft p-3 text-sm text-success">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden /> NetPort and the statement agree.
        </p>
      )}
      <List title="In NetPort, not in the statement" hint="Check these first: the money may not have arrived. Payments close to the start or end of the statement are left out." total={d.notInStatement.total}>
        {d.notInStatement.rows.map((r) => (
          <Item key={r.paymentId} left={r.customer ? `${r.customer.name} · ${r.customer.accountNumber}` : "No customer"} amount={r.amount} note={`${r.code ?? "No code, so it cannot be found in the statement"} · ${when(r.paidAt)}`} />
        ))}
      </List>
      <List title="In the statement, not in NetPort" hint="These lines could not be saved. Import the file again, or add the payment by hand." total={d.notInNetport.total}>
        {d.notInNetport.rows.map((r) => <Item key={r.line} left={`Line ${r.line}${r.code ? ` · ${r.code}` : ""}`} amount={r.amount} note={r.message ?? when(r.paidAt)} />)}
      </List>
      <List title="Different amounts" hint="The same code with another amount." total={d.differentAmount.total}>
        {d.differentAmount.rows.map((r) => <Item key={r.line} left={`${r.code}${r.customer ? ` · ${r.customer.name}` : ""}`} amount={r.amount} note={`NetPort has ${kes(r.recorded)}`} />)}
      </List>
      {d.days.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Day by day</h3>
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="h-9 text-xs">Day</TableHead>
                  <TableHead className="h-9 text-right text-xs">Statement</TableHead>
                  <TableHead className="h-9 text-right text-xs">NetPort</TableHead>
                  <TableHead className="h-9 text-right text-xs">Difference</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {d.days.map((r) => (
                  <TableRow key={r.day}>
                    <TableCell className="whitespace-nowrap text-xs">{formatDate(`${r.day}T09:00:00Z`)}</TableCell>
                    <TableCell className="num text-right text-xs">{kes(r.statement)}</TableCell>
                    <TableCell className="num text-right text-xs">
                      {kes(r.credited + r.waiting)}
                      {r.waiting > 0 && <span className="block text-muted-foreground">{kes(r.waiting)} waiting</span>}
                    </TableCell>
                    <TableCell className={cn("num text-right text-xs", r.difference !== 0 && "font-semibold text-warning")}>{r.difference === 0 ? "None" : kes(r.difference)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}

function List({ title, hint, total, children }: { title: string; hint: string; total: number; children: ReactNode[] }) {
  if (!total) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{title} ({total})</h3>
      <p className="text-xs text-muted-foreground">{hint}</p>
      <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border" tabIndex={0} aria-label={title}>{children}</ul>
      {total > children.length && <p className="text-xs text-muted-foreground">Showing the first {children.length}.</p>}
    </section>
  );
}

function Item({ left, amount, note }: { left: string; amount: number | null; note: string }) {
  return (
    <li className="px-3 py-2 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate">{left}</span>
        {amount !== null && <span className="num shrink-0 font-semibold">{kes(amount)}</span>}
      </div>
      <p className="text-xs text-muted-foreground">{note}</p>
    </li>
  );
}
