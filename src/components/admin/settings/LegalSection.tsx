import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileText, Loader2, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { LEGAL_DOC_LIST, blanksIn, policyDraft, type DraftFacts, type LegalDocKey } from "@/lib/isp-policy-drafts";
import { legalApi } from "@/lib/legal-api";
import { formatDate } from "@/lib/format";
import { SectionHeader } from "./SectionHeader";

const MAX = 60_000;
type Texts = Record<LegalDocKey, string>;
const EMPTY: Texts = { terms: "", privacy: "", refunds: "", complaints: "", outageCredit: "" };
const textsOf = (d: Texts): Texts => ({ terms: d.terms, privacy: d.privacy, refunds: d.refunds ?? "", complaints: d.complaints ?? "", outageCredit: d.outageCredit ?? "" });

/** Settings → Customer app: the ISP's own policies, from ready drafts or its own words. Nothing is public until it is published here. */
export function LegalSection({ slug, facts }: { slug?: string | null; facts: DraftFacts }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["admin", "legal"], queryFn: legalApi.adminGet });
  const [texts, setTexts] = useState<Texts>(EMPTY);
  const [doc, setDoc] = useState<LegalDocKey>("terms");
  const [require, setRequire] = useState(false);
  const [replacing, setReplacing] = useState(false);
  useEffect(() => {
    if (!data) return;
    setTexts(textsOf(data));
    setRequire(data.requireAcceptance);
  }, [data]);

  const save = useMutation({
    mutationFn: (publish: boolean) => legalApi.adminSave({ ...texts, requireAcceptance: require, publish }),
    onSuccess: (next, publish) => {
      toast.success(publish && next.requireAcceptance ? `Published as version ${next.version}. Customers will be asked to accept it.` : publish ? "Published" : "Saved");
      qc.setQueryData(["admin", "legal"], next);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (error && !data)
    return (
      <article className="space-y-3 rounded-xl border border-border bg-card p-6 shadow-xs">
        <p role="alert" className="text-sm text-danger">{errorMessage(error)}</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
      </article>
    );
  if (isLoading || !data) return <Skeleton className="h-64 w-full rounded-xl" />;

  const saved = textsOf(data);
  const dirty = require !== data.requireAcceptance || LEGAL_DOC_LIST.some((d) => texts[d.key] !== saved[d.key]);
  const unfinished = LEGAL_DOC_LIST.filter((d) => blanksIn(texts[d.key]));
  const now = LEGAL_DOC_LIST.find((d) => d.key === doc)!;
  const text = texts[doc];
  const blanks = blanksIn(text);
  const base = typeof window !== "undefined" ? window.location.origin : "";
  const q = slug ? `?tenant=${encodeURIComponent(slug)}` : "";
  const fillDraft = () => setTexts((t) => ({ ...t, [doc]: policyDraft(doc, facts) }));
  return (
    <article className="space-y-4 rounded-xl border border-border bg-card p-6 shadow-xs">
      <SectionHeader icon={ScrollText} guide="policies" title="Terms & policies" subtitle="Your own terms, privacy policy, refunds, complaints and outage credit, for your customers to read." />
      {data.version > 0 && <p className="text-sm text-muted-foreground">Version {data.version}{data.publishedAt && `, published ${formatDate(data.publishedAt)}`}.</p>}

      <div role="group" aria-label="Document" className="flex flex-wrap gap-2">
        {LEGAL_DOC_LIST.map((d) => (
          <Button key={d.key} type="button" size="sm" variant={d.key === doc ? "default" : "outline"} aria-pressed={d.key === doc} onClick={() => setDoc(d.key)}>
            {d.title}
            <span className="ml-1.5 text-xs font-normal opacity-80">{texts[d.key] !== saved[d.key] ? "not saved" : saved[d.key] ? "published" : "empty"}</span>
          </Button>
        ))}
      </div>

      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="legal-text">{now.title}</Label>
          <Button type="button" size="sm" variant="outline" onClick={() => (text.trim() ? setReplacing(true) : fillDraft())}><FileText className="mr-1 h-3.5 w-3.5" aria-hidden /> Use the ready draft</Button>
        </div>
        <Textarea id="legal-text" rows={14} maxLength={MAX} value={text} onChange={(e) => setTexts((t) => ({ ...t, [doc]: e.target.value }))} placeholder="Press Use the ready draft, or write your own." aria-describedby="legal-hint" />
        <p id="legal-hint" className={blanks ? "mt-1 text-sm text-warning" : "mt-1 text-xs text-muted-foreground"}>
          {blanks ? `${blanks} place${blanks === 1 ? "" : "s"} left to fill in. Look for [fill in and write your own details there.` : "A line that starts with # becomes a heading. Ask a lawyer to read it before you publish."}
        </p>
        {saved[doc] && <a className="mt-2 inline-flex items-center gap-1 text-sm text-primary hover:underline" href={`${base}${now.path}${q}`} target="_blank" rel="noreferrer">See the public page <ExternalLink className="h-3 w-3" aria-hidden /></a>}
      </div>

      <label className="flex items-start gap-3">
        <Switch checked={require} onCheckedChange={setRequire} disabled={!texts.terms.trim()} />
        <span className="text-sm">
          <span className="font-medium">Customers must accept the terms</span>
          <span className="block text-muted-foreground">They see the terms when they next open the app and can't continue until they tap Accept. The date they accepted is recorded.</span>
        </span>
      </label>

      {unfinished.length > 0 && <p role="status" className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">Not ready to publish: {unfinished.map((d) => d.title).join(", ")}. Fill in what is missing, or empty the text.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={() => save.mutate(false)} disabled={!dirty || save.isPending || unfinished.length > 0}>
          Save small corrections
        </Button>
        <Button onClick={() => save.mutate(true)} disabled={save.isPending || unfinished.length > 0 || !LEGAL_DOC_LIST.some((d) => texts[d.key].trim())}>
          {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          {require ? "Publish new version (customers accept again)" : "Publish new version"}
        </Button>
      </div>

      <AlertDialog open={replacing} onOpenChange={setReplacing}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your text with the draft?</AlertDialogTitle>
            <AlertDialogDescription>What is in the box now is replaced. Customers keep seeing the published text until you save or publish.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep mine</AlertDialogCancel>
            <AlertDialogAction onClick={fillDraft}>Use the draft</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}
