import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { SectionHeader } from "@/components/admin/settings/SectionHeader";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { BalanceWarnings } from "./BalanceWarnings";
import { SmsGatewaysSection } from "@/components/admin/settings/SmsGatewaysSection";
import { errorMessage } from "@/lib/api";
import { MESSAGES_KEY, messagesApi } from "@/lib/messages-api";
import { toast } from "@/hooks/use-toast";

/** Messages, Settings: when to warn, the sender name, and the ISP's own gateways. Each part by its own permission. */
export function MessageSettings() {
  const { can } = useAdminPermissions();
  return (
    <div className="space-y-6">
      {can("messages.wallet") && <BalanceWarnings />}
      {can("messages.gateways") && <SenderName />}
      {can("messages.gateways") && <SmsGatewaysSection />}
    </div>
  );
}

function SenderName() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: [...MESSAGES_KEY, "settings"], queryFn: messagesApi.settings });
  const [sender, setSender] = useState("");
  useEffect(() => {
    if (!q.data) return;
    setSender(q.data.senderId ?? "");
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => messagesApi.saveSettings({ senderId: sender.trim() || null }),
    onSuccess: () => {
      toast({ title: "Saved" });
      void qc.invalidateQueries({ queryKey: MESSAGES_KEY });
      void qc.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  if (q.isLoading) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (q.isError) return <EmptyState title="Could not load the settings" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Try again</Button>} />;
  return (
        <form className="rounded-xl border border-border bg-card p-5 shadow-xs" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <SectionHeader icon={SlidersHorizontal} guide="notifications" title="Sender name" subtitle="The name people see on SMS through NetPort." />
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="msg-sender">Sender name</Label>
              <Input id="msg-sender" className="mt-1" maxLength={20} value={sender} onChange={(e) => setSender(e.target.value)} placeholder="NetPort's name" />
              <p className="mt-1 text-xs text-muted-foreground">Only a name the SMS company has approved works. Leave empty to use NetPort's.</p>
            </div>
          </div>
          <Button type="submit" className="mt-4" disabled={save.isPending}>Save</Button>
        </form>
  );
}
