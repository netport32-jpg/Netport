import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageCircle, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { CopyButton } from "@/components/admin/network/CopyButton";
import { errorMessage } from "@/lib/api";
import { connectionRequestsApi, requestSettingsKey, type PayWhen, type RequestSettings } from "@/lib/connection-requests-api";
import { cn } from "@/lib/utils";
import { SectionHeader } from "./SectionHeader";

const PAY_WHEN: { id: PayWhen; title: string; text: string }[] = [
  { id: "after_install", title: "After installation", text: "When the customer confirms the finished job, an M-Pesa prompt goes to their phone." },
  { id: "before_visit", title: "Before the visit", text: "When you book the visit, they get an SMS with a link to pay." },
];

/** Settings → Service rules: how people who want to be connected reach the ISP and when they pay. */
export function NewRequestsSection() {
  const qc = useQueryClient();
  const { data, error, refetch } = useQuery({ queryKey: requestSettingsKey, queryFn: connectionRequestsApi.settings });
  const [draft, setDraft] = useState<RequestSettings | null>(null);
  const [hours, setHours] = useState("");
  const [back, setBack] = useState("");
  useEffect(() => {
    if (!data) return;
    setDraft(data);
    setHours(String(data.remindAfterHours));
    setBack(String(data.moveRefundPercent));
  }, [data]);

  const save = useMutation({
    mutationFn: (s: RequestSettings) => connectionRequestsApi.setSettings({ payWhen: s.payWhen, remindAfterHours: Number(hours), websiteForm: s.websiteForm, moveRefundPercent: Number(back) }),
    onSuccess: (saved) => {
      qc.setQueryData(requestSettingsKey, saved);
      toast.success("New request settings saved");
    },
  });

  if (error && !draft)
    return (
      <article className="space-y-3 rounded-xl border border-border bg-card p-6 shadow-xs">
        <SectionHeader icon={UserPlus} guide="requests" title="New requests" subtitle="How new customers reach you and when they pay." />
        <p className="text-sm text-danger">{errorMessage(error)}</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
      </article>
    );
  if (!draft || !data) return <Skeleton className="h-72 w-full rounded-xl" />;

  const n = Number(hours);
  const hoursOk = /^\d+$/.test(hours) && n >= 1 && n <= 48;
  const backOk = /^\d+$/.test(back) && Number(back) <= 100;
  const dirty = back !== String(data.moveRefundPercent) || draft.payWhen !== data.payWhen || draft.websiteForm !== data.websiteForm || hours !== String(data.remindAfterHours);

  return (
    <article id="new-requests" className="scroll-mt-24 space-y-6 rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SectionHeader icon={UserPlus} guide="requests" title="New requests" subtitle="How new customers reach you and when they pay." />
        <Link to="/admin/requests" className="text-sm font-medium text-primary hover:underline">Open New requests</Link>
      </div>

      <fieldset className="space-y-2">
        <legend id="pay-when" className="text-sm font-medium">When a new customer pays for their first package</legend>
        <RadioGroup aria-labelledby="pay-when" value={draft.payWhen} onValueChange={(v) => setDraft({ ...draft, payWhen: v as PayWhen })} className="grid gap-2 sm:grid-cols-2">
          {PAY_WHEN.map((o) => (
            <label key={o.id} className={cn("flex cursor-pointer gap-3 rounded-lg border p-3", draft.payWhen === o.id ? "border-primary bg-primary-soft" : "border-border")}>
              <RadioGroupItem value={o.id} className="mt-0.5" aria-label={o.title} />
              <span>
                <span className="block text-sm font-medium">{o.title}</span>
                <span className="block text-xs text-muted-foreground">{o.text}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
        <p className="text-xs text-muted-foreground">Their internet starts only once the full price is paid. Visits already booked keep the rule they were booked with.</p>
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor="remind-hours">Remind us when nobody has called after</Label>
        <div className="flex items-center gap-2 text-sm">
          <Input id="remind-hours" type="number" inputMode="numeric" min={1} max={48} value={hours} onChange={(e) => setHours(e.target.value)} className="w-20" aria-invalid={!hoursOk} aria-describedby="remind-hint" />
          working hours
        </div>
        <p id="remind-hint" className={cn("text-xs", hoursOk ? "text-muted-foreground" : "text-danger")}>
          {hoursOk ? "Working hours are Monday to Saturday, 08:00 to 18:00." : "Enter a whole number from 1 to 48."}
        </p>
      </div>

      <div className="space-y-3 rounded-lg border border-border p-4">
        <label className="flex items-start gap-3">
          <Switch checked={draft.websiteForm} onCheckedChange={(v) => setDraft({ ...draft, websiteForm: v })} aria-label="Let anyone ask to be connected" />
          <span className="text-sm">
            <span className="font-medium">Let anyone ask to be connected</span>
            <span className="block text-muted-foreground">
              Anyone with this link can send a request. When it's off, only friends invited by your customers can.
            </span>
          </span>
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <p className="min-w-0 break-all font-mono text-xs text-muted-foreground">{draft.link}</p>
          <div className="flex gap-2">
            <CopyButton text={draft.link} label="Copy link" variant="outline" />
            <Button asChild size="sm" variant="outline" className="h-7">
              <a href={`https://wa.me/?text=${encodeURIComponent(`Get connected to our internet. Send us your details here: ${draft.link}`)}`} target="_blank" rel="noreferrer noopener">
                <MessageCircle className="h-3.5 w-3.5" aria-hidden /> Share on WhatsApp
              </a>
            </Button>
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="move-refund">Moving house: fee given back when a customer cancels before the visit</Label>
        <div className="flex items-center gap-2 text-sm">
          <Input id="move-refund" type="number" inputMode="numeric" min={0} max={100} value={back} onChange={(e) => setBack(e.target.value)} className="w-20" aria-invalid={!backOk} aria-describedby="move-refund-hint" />
          percent
        </div>
        <p id="move-refund-hint" className={cn("text-xs", backOk ? "text-muted-foreground" : "text-danger")}>
          {backOk ? "Customers see this before they agree to a fee. It goes back to their account, and when you cancel the move they always get all of it. Keep it the same as your refund policy." : "Enter a whole number from 0 to 100."}
        </p>
      </div>

      {save.isError && <p role="alert" className="text-sm text-danger">{errorMessage(save.error)}</p>}
      <div className="flex justify-end">
        <Button onClick={() => save.mutate(draft)} disabled={!dirty || !hoursOk || !backOk || save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button>
      </div>
    </article>
  );
}
