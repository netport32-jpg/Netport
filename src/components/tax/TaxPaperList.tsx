import { Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import type { TaxPaper } from "@/lib/tax-api";
import { printTaxInvoice } from "@/lib/tax-print";
import { kes2 } from "./tax-words";

export const openPaper = (d: Parameters<typeof printTaxInvoice>[0]) => {
  if (!printTaxInvoice(d)) toast.error("Your browser blocked the page. Allow pop-ups for this site, then try again.");
};

/** Accepted tax invoices as the buyer sees them. */
export function TaxPaperList({ papers }: { papers: TaxPaper[] }) {
  return (
    <ul className="divide-y divide-border">
      {papers.map((d) => (
        <li key={d.id} className="flex items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{d.kind === "credit_note" ? "Credit note" : d.description}</p>
            <p className="break-words text-xs text-muted-foreground">{formatDate(d.soldAt)} · {kes2(d.amount)}{d.tax ? `, tax ${kes2(d.tax)}` : ""} · {d.number}</p>
          </div>
          <Button size="lg" variant="outline" onClick={() => openPaper(d)} aria-label={`Open ${d.number}`}><Printer aria-hidden /> Open</Button>
        </li>
      ))}
    </ul>
  );
}
