import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export function Pager({ meta, onPage }: { meta: { page: number; limit: number; total: number; hasMore: boolean }; onPage: (page: number) => void }) {
  if (meta.total === 0) return null;
  const from = (meta.page - 1) * meta.limit + 1;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
      <span>{from.toLocaleString("en-KE")} to {Math.min(meta.total, from + meta.limit - 1).toLocaleString("en-KE")} of {meta.total.toLocaleString("en-KE")}</span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}><ChevronLeft className="h-4 w-4" aria-hidden /> Back</Button>
        <Button variant="outline" size="sm" disabled={!meta.hasMore} onClick={() => onPage(meta.page + 1)}>Next <ChevronRight className="h-4 w-4" aria-hidden /></Button>
      </div>
    </nav>
  );
}
