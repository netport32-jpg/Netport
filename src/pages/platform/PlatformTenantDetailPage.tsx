/**
 * Standalone tenant detail route (/platform/tenants/:id).
 * Same detail body as the tenants list Sheet (`TenantDetailPanel`).
 */
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { TenantDetailPanel } from "@/components/platform/TenantDetailPanel";
import { ProblemsList, useProblems } from "@/components/platform/ProblemsList";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TenantOps } from "@/components/platform/TenantOps";
import { platformApi } from "@/lib/platform-api";
import type { Tenant } from "@/lib/platform-types";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";

export default function PlatformTenantDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "problems" ? "problems" : "overview";
  const count = useProblems(id ?? "").data?.problems.length;
  const [confirm, setConfirm] = useState<{ kind: "suspend" | "reactivate"; tenant: Tenant; reason?: string } | null>(null);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["plat"] });
  };

  const suspend = useMutation({
    mutationFn: ({ tenantId, reason }: { tenantId: string; reason: string }) => platformApi.suspendTenant(tenantId, reason),
    onSuccess: (t) => {
      toast({ title: "Tenant suspended", description: `${t.name} blocked. Recorded in the audit log.` });
      invalidate();
      setConfirm(null);
    },
    onError: (e) => toast({ title: "Could not suspend", description: errorMessage(e), variant: "destructive" }),
  });
  const reactivate = useMutation({
    mutationFn: (tenantId: string) => platformApi.reactivateTenant(tenantId),
    onSuccess: (t) => {
      toast({ title: "Tenant reactivated", description: `${t.name} restored. Recorded in the audit log.` });
      invalidate();
      setConfirm(null);
    },
    onError: (e) => toast({ title: "Could not reactivate", description: errorMessage(e), variant: "destructive" }),
  });

  if (!id) {
    return (
      <p className="text-sm text-muted-foreground">
        Missing tenant id. <Link to="/platform/tenants" className="text-primary underline-offset-2 hover:underline">Back to tenants</Link>
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => navigate("/platform/tenants")}>
        <ArrowLeft className="mr-1 h-4 w-4" /> All tenants
      </Button>

      <Tabs value={tab} onValueChange={(v) => setParams(v === "problems" ? { tab: v } : {}, { replace: true })}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="problems">Problems{count ? ` (${count})` : ""}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="space-y-4">
          <TenantDetailPanel
            tenantId={id}
            onSuspend={(t) => setConfirm({ kind: "suspend", tenant: t })}
            onReactivate={(t) => setConfirm({ kind: "reactivate", tenant: t })}
          />
          <TenantOps tenantId={id} />
        </TabsContent>
        <TabsContent value="problems">
          <ProblemsList tenantId={id} />
        </TabsContent>
      </Tabs>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "suspend" ? `Suspend ${confirm.tenant.name}?` : `Reactivate ${confirm?.tenant.name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "suspend"
                ? "End-customer services will be blocked. This will be recorded in the audit log."
                : "Services resume immediately. This will be recorded in the audit log."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirm?.kind === "suspend" && (
            <div className="space-y-2">
              <Label htmlFor="detail-reason">Reason (logged to audit)</Label>
              <Textarea
                id="detail-reason"
                maxLength={200}
                value={confirm.reason ?? ""}
                onChange={(e) => setConfirm({ ...confirm, reason: e.target.value })}
                placeholder="Non-payment, ToS violation, etc."
              />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={suspend.isPending || reactivate.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (!confirm) return;
                if (confirm.kind === "suspend") {
                  const reason = confirm.reason?.trim() ?? "";
                  suspend.mutate({ tenantId: confirm.tenant.id, reason: reason.length >= 3 ? reason : "Manual suspension" });
                } else {
                  reactivate.mutate(confirm.tenant.id);
                }
              }}
            >
              {confirm?.kind === "suspend" ? "Suspend" : "Reactivate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
