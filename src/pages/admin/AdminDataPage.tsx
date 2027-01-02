import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, RotateCcw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { saveBlob, workspaceApi, type DeletedItem, type RecycleKind } from "@/lib/workspace-api";

const KIND_LABEL: Record<RecycleKind, string> = { customer: "Customer", plan: "Package", voucher: "Promo code", campaign: "Campaign" };

/** Settings → Data & recovery: download everything, and undo a deletion. */
export default function AdminDataPage() {
  const { can, canAny } = useAdminPermissions();
  const canExport = can("settings.manage");
  const canRestore = canAny(["customers.edit", "plans.manage", "vouchers.manage", "campaigns.manage"]);

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Data & recovery</h1>
        <p className="text-sm text-muted-foreground">Your business data belongs to you. Download all of it at any time, and bring back things deleted by mistake.</p>
      </header>
      {canExport && <ExportCard />}
      {canRestore && <RecentlyDeleted />}
      <RetentionCard />
    </div>
  );
}

function ExportCard() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const blob = await workspaceApi.exportZip();
      saveBlob(`netport-export-${new Date().toISOString().slice(0, 10)}.zip`, blob);
      toast({ title: "Download started", description: "A zip of CSV files, one per table. Open it with Excel, Google Sheets or any spreadsheet." });
    } catch (e) {
      toast({ title: "Couldn't prepare the download", description: errorMessage(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Download className="h-5 w-5 text-primary" /> Download all your data
      </h2>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        Customers, packages, payments, invoices, tickets, routers, messages and the activity log, as CSV files in one zip. Passwords, keys and router secrets are left out
        for safety. Only the workspace owner can download it, and you'll be asked for your second sign-in step.
      </p>
      <Button className="mt-4" onClick={run} disabled={busy}>
        {busy ? "Preparing…" : "Download zip"}
      </Button>
    </section>
  );
}

function RecentlyDeleted() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["workspace", "deleted"], queryFn: workspaceApi.deleted });
  const restore = useMutation({
    mutationFn: (i: DeletedItem) => workspaceApi.restore(i.kind, i.id),
    onSuccess: (r) => {
      toast({ title: "Restored", description: r.note });
      void qc.invalidateQueries({ queryKey: ["workspace", "deleted"] });
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast({ title: "Couldn't restore", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <section className="space-y-3">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <RotateCcw className="h-5 w-5 text-primary" /> Recently deleted
        </h2>
        <p className="text-sm text-muted-foreground">
          Customers can be restored for 30 days; after that their personal details are erased (their payments stay in your records). Packages, promo codes and campaigns
          come back switched off, so nothing changes for customers until you turn them on.
        </p>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-40 w-full rounded-xl" />
      ) : q.isError ? (
        <EmptyState title="Couldn't load deleted items" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : !q.data?.length ? (
        <EmptyState title="Nothing deleted recently" description="Anything your team deletes shows up here first." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>What</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Deleted</TableHead>
                <TableHead>By</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {q.data.map((i) => (
                <TableRow key={`${i.kind}:${i.id}`}>
                  <TableCell className="text-muted-foreground">{KIND_LABEL[i.kind]}</TableCell>
                  <TableCell>
                    <div className="font-medium">{i.name}</div>
                    {i.detail && <div className="text-xs text-muted-foreground">{i.detail}</div>}
                  </TableCell>
                  <TableCell>
                    {formatDate(i.deletedAt)}
                    {i.restorableUntil && <div className="text-xs text-muted-foreground">Restore by {formatDate(i.restorableUntil)}</div>}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{i.deletedBy ?? "—"}</TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate(i)}>
                      Restore
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

function RetentionCard() {
  return (
    <section className="rounded-xl border border-border bg-muted/30 p-5 text-sm">
      <h2 className="flex items-center gap-2 font-semibold">
        <ShieldCheck className="h-4 w-4 text-primary" /> How long NetPort keeps your data
      </h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>Everything, for as long as your account is open.</li>
        <li>Deleted customers: 30 days to restore, then personal details are erased. Payment records stay, as the law requires.</li>
        <li>If you close your account: download your data within 30 days. After that it may be deleted.</li>
        <li>A customer on legal hold: nothing is erased until you end the hold.</li>
        <li>Assistant chats: the number of days you choose under AI assistant & WhatsApp.</li>
        <li>Activity log: at least 2 years. Sign-in codes: 7 days.</li>
      </ul>
    </section>
  );
}
