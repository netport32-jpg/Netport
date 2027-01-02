import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { statusApi, type StatusPagePrefs } from "@/lib/s10-api";
import { SectionHeader } from "./SectionHeader";

/** Public status page switch (§8.2). Off until the ISP decides to show its outage history. */
export function StatusPageSection({ slug }: { slug?: string | null }) {
  const qc = useQueryClient();
  const key = ["admin", "status-page"];
  const { data } = useQuery({ queryKey: key, queryFn: statusApi.settings });
  const save = useMutation({
    mutationFn: statusApi.saveSettings,
    onSuccess: (p) => {
      qc.setQueryData(key, p);
      toast({ title: p.enabled ? "Status page is on" : "Status page is off" });
    },
    onError: (e) => toast({ title: "Could not save", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-6 shadow-xs">
      <SectionHeader icon={Activity} guide="status" title="Public status page" subtitle="Customers see open outages you have confirmed, your sites, and past outages. Anyone with your portal link can open it." />
      <div className="flex items-center gap-3">
        <Switch id="status-on" checked={data?.enabled ?? false} disabled={!data || save.isPending} onCheckedChange={(enabled) => save.mutate({ ...data!, enabled })} />
        <Label htmlFor="status-on">Show the status page</Label>
        {data?.enabled && (
          <a href={slug ? `/status?tenant=${slug}` : "/status"} target="_blank" rel="noreferrer" className="text-sm font-medium text-primary hover:underline">
            Open it
          </a>
        )}
      </div>
      {data?.enabled && (
        <div className="flex items-center gap-3">
          <Label htmlFor="status-days">Show past outages for</Label>
          <Select value={String(data.historyDays)} disabled={save.isPending} onValueChange={(v) => save.mutate({ ...data, historyDays: Number(v) as StatusPagePrefs["historyDays"] })}>
            <SelectTrigger id="status-days" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[7, 30, 90].map((d) => (
                <SelectItem key={d} value={String(d)}>
                  {d} days
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </section>
  );
}
