import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { waTemplatesApi, type WaPreset, type WaTemplate, type WaTemplateStatus } from "@/lib/wa-templates-api";

const STATUS: Record<WaTemplateStatus, { label: string; tone: "neutral" | "warning" | "success" | "danger" }> = {
  draft: { label: "Not sent for approval", tone: "neutral" },
  pending: { label: "Waiting for Meta", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  paused: { label: "Paused by Meta", tone: "warning" },
};
const LANG = { en: "English", sw: "Kiswahili" } as const;

/**
 * WhatsApp notices: receipts and reminders on WhatsApp instead of SMS. WhatsApp only lets a
 * business start a chat with a template Meta has approved, so each notice is sent for review once.
 */
export function WhatsappNoticesSection({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["wa-templates"], queryFn: waTemplatesApi.list });
  const whatsappFirst = !!q.data?.whatsappFirst;
  const toggle = useMutation({
    mutationFn: waTemplatesApi.setWhatsappFirst,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["wa-templates"] });
      toast({ title: "Saved" });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  const refresh = useMutation({
    mutationFn: waTemplatesApi.refresh,
    onSuccess: (d) => qc.setQueryData(["wa-templates"], d),
    onError: (e) => toast({ title: "Couldn't check with Meta", description: errorMessage(e), variant: "destructive" }),
  });

  if (q.isLoading) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (!q.data) return null;
  const approved = q.data.data.filter((t) => t.status === "approved").length;

  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <MessageCircle className="mt-0.5 h-5 w-5 text-success" />
          <div>
            <h2 className="font-semibold">WhatsApp notices</h2>
            <p className="text-sm text-muted-foreground">
              Send receipts and reminders on WhatsApp first, with SMS only when WhatsApp can't be used. Meta must approve each notice once (usually minutes to a day). Meta bills these messages to your WhatsApp account.
            </p>
          </div>
        </div>
        {q.data.provider && q.data.provider !== "twilio" && (
          <Button size="sm" variant="outline" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
            <RefreshCw className="mr-1 h-3.5 w-3.5" /> {refresh.isPending ? "Checking…" : "Check approvals"}
          </Button>
        )}
      </div>

      {!q.data.provider ? (
        <p className="rounded-lg bg-muted/60 p-3 text-sm">
          Connect your WhatsApp number first under <Link to="/admin/assistant" className="font-medium text-primary hover:underline">Settings → AI assistant & WhatsApp</Link>.
        </p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
            <div>
              <p className="text-sm font-semibold">Send notices on WhatsApp first</p>
              <p className="text-xs text-muted-foreground">{approved ? `${approved} approved notice${approved === 1 ? "" : "s"} will go on WhatsApp; the rest stay on SMS.` : "Nothing approved yet, so notices stay on SMS for now."}</p>
            </div>
            <Switch checked={whatsappFirst} disabled={!canEdit || toggle.isPending} onCheckedChange={(v) => toggle.mutate(v)} aria-label="WhatsApp first" />
          </div>
          <div className="space-y-3">
            {q.data.presets.map((p) => (
              <PresetRow key={p.eventKey} preset={p} saved={q.data.data.filter((t) => t.eventKey === p.eventKey)} provider={q.data.provider!} canEdit={canEdit} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function PresetRow({ preset, saved, provider, canEdit }: { preset: WaPreset; saved: WaTemplate[]; provider: "meta" | "dialog360" | "twilio"; canEdit: boolean }) {
  const [lang, setLang] = useState<"en" | "sw">(saved[0]?.language ?? "en");
  const t = saved.find((s) => s.language === lang);
  return (
    <details className="rounded-lg border border-border p-3" open={false}>
      <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">{preset.label}</span>
        <span className="flex flex-wrap gap-1.5">
          {saved.length === 0 ? (
            <StatusBadge status="lead" label="Not set up" tone="neutral" />
          ) : (
            saved.map((s) => <StatusBadge key={s.id} status="lead" label={`${LANG[s.language]}: ${STATUS[s.status].label}`} tone={STATUS[s.status].tone} />)
          )}
        </span>
      </summary>
      <div className="mt-3 flex gap-2">
        {(["en", "sw"] as const).map((l) => (
          <Button key={l} size="sm" variant={lang === l ? "default" : "outline"} onClick={() => setLang(l)}>
            {LANG[l]}
          </Button>
        ))}
      </div>
      <TemplateEditor key={`${preset.eventKey}-${lang}-${t?.id ?? "new"}-${t?.status ?? ""}`} preset={preset} lang={lang} t={t} provider={provider} canEdit={canEdit} />
    </details>
  );
}

function TemplateEditor({ preset, lang, t, provider, canEdit }: { preset: WaPreset; lang: "en" | "sw"; t: WaTemplate | undefined; provider: "meta" | "dialog360" | "twilio"; canEdit: boolean }) {
  const qc = useQueryClient();
  const [body, setBody] = useState(t?.body ?? preset.body[lang]);
  const [sid, setSid] = useState("");
  const done = () => void qc.invalidateQueries({ queryKey: ["wa-templates"] });
  const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });
  const save = useMutation({ mutationFn: () => waTemplatesApi.save({ eventKey: preset.eventKey, language: lang, body, params: preset.params }), onSuccess: done, onError: fail("Couldn't save") });
  const submit = useMutation({
    mutationFn: async () => {
      const saved = t && t.body === body ? t : await waTemplatesApi.save({ eventKey: preset.eventKey, language: lang, body, params: preset.params });
      return waTemplatesApi.submit(saved.id);
    },
    onSuccess: () => {
      toast({ title: "Sent to Meta for approval", description: "Use Check approvals in a while to see the result." });
      done();
    },
    onError: fail("Couldn't send for approval"),
  });
  const twilio = useMutation({
    mutationFn: async () => {
      const saved = t ?? (await waTemplatesApi.save({ eventKey: preset.eventKey, language: lang, body, params: preset.params }));
      return waTemplatesApi.twilioSid(saved.id, sid.trim());
    },
    onSuccess: done,
    onError: fail("Couldn't save"),
  });
  const remove = useMutation({ mutationFn: () => waTemplatesApi.remove(t!.id), onSuccess: done, onError: fail("Couldn't remove") });
  const changed = body !== (t?.body ?? preset.body[lang]);

  return (
    <div className="mt-3 space-y-2">
      <Textarea rows={3} value={body} maxLength={1024} disabled={!canEdit} onChange={(e) => setBody(e.target.value)} />
      <p className="text-xs text-muted-foreground">
        Values: {preset.params.map((p, i) => `{{${i + 1}}} = ${p.replace("_", " ")}`).join(", ")}. Keep it a plain account update: Meta rejects notices that advertise.
      </p>
      {t?.rejectionReason && <p className="text-xs text-danger">Meta's reason: {t.rejectionReason}</p>}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          {provider === "twilio" ? (
            <>
              <Input className="h-8 w-72 font-mono text-xs" placeholder="Twilio Content SID (HX…)" value={sid} onChange={(e) => setSid(e.target.value)} />
              <Button size="sm" disabled={twilio.isPending || !/^HX[0-9a-f]{32}$/i.test(sid.trim())} onClick={() => twilio.mutate()}>
                Use this approved template
              </Button>
              <span className="w-full text-xs text-muted-foreground">With Twilio, create the same text in Twilio's Content Template Builder, get it approved there, then paste its Content SID.</span>
            </>
          ) : (
            <Button size="sm" disabled={submit.isPending || (t?.status === "pending" && !changed) || (t?.status === "approved" && !changed)} onClick={() => submit.mutate()}>
              {submit.isPending ? "Sending…" : t?.status === "approved" && !changed ? "Approved" : "Send for approval"}
            </Button>
          )}
          {changed && (
            <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate()}>
              Save draft
            </Button>
          )}
          {t && (
            <Button size="sm" variant="ghost" className="text-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Remove
            </Button>
          )}
        </div>
      )}
      {t?.status === "approved" && changed && <p className="text-xs text-warning">Changing an approved notice sends it back for approval; until then it goes by SMS.</p>}
    </div>
  );
}
