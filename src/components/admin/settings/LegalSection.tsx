import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { legalApi } from "@/lib/legal-api";
import { formatDate } from "@/lib/format";

const MAX = 60_000;

/** Settings → Customer app: the ISP's own terms of service and privacy policy, and whether customers must accept them. */
export function LegalSection({ slug }: { slug?: string | null }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["admin", "legal"], queryFn: legalApi.adminGet });
  const [terms, setTerms] = useState("");
  const [privacy, setPrivacy] = useState("");
  const [require, setRequire] = useState(false);
  useEffect(() => {
    if (!data) return;
    setTerms(data.terms);
    setPrivacy(data.privacy);
    setRequire(data.requireAcceptance);
  }, [data]);

  const save = useMutation({
    mutationFn: (publish: boolean) => legalApi.adminSave({ terms, privacy, requireAcceptance: require, publish }),
    onSuccess: (next, publish) => {
      toast.success(publish && next.requireAcceptance ? `Published as version ${next.version}. Customers will be asked to accept it.` : "Saved");
      qc.setQueryData(["admin", "legal"], next);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (isLoading || !data) return <Skeleton className="h-64 w-full rounded-xl" />;

  const dirty = terms !== data.terms || privacy !== data.privacy || require !== data.requireAcceptance;
  const base = typeof window !== "undefined" ? window.location.origin : "";
  const q = slug ? `?tenant=${encodeURIComponent(slug)}` : "";
  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <header className="mb-4 flex items-start gap-3">
        <ScrollText className="mt-0.5 h-5 w-5 text-muted-foreground" aria-hidden />
        <div>
          <h2 className="text-base font-semibold">Terms & privacy</h2>
          <p className="text-sm text-muted-foreground">
            Your own terms of service and privacy policy, shown to your customers. Plain text: a line starting with # becomes a heading.
            {data.version > 0 && <> Version {data.version}{data.publishedAt && `, published ${formatDate(data.publishedAt)}`}.</>}
          </p>
        </div>
      </header>
      <div className="grid gap-4">
        <div>
          <Label htmlFor="legal-terms">Terms of service</Label>
          <Textarea id="legal-terms" rows={10} maxLength={MAX} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={"# Payment\nPackages are paid in advance…\n\n# Fair use\n…"} />
          <p className="mt-1 text-right text-xs text-muted-foreground">{terms.length.toLocaleString()} / {MAX.toLocaleString()}</p>
        </div>
        <div>
          <Label htmlFor="legal-privacy">Privacy policy</Label>
          <Textarea id="legal-privacy" rows={8} maxLength={MAX} value={privacy} onChange={(e) => setPrivacy(e.target.value)} placeholder={"# What we collect\nYour name, phone number and usage…\n\n# Your rights (Data Protection Act, 2019)\n…"} />
        </div>
        <label className="flex items-start gap-3">
          <Switch checked={require} onCheckedChange={setRequire} disabled={!terms.trim()} />
          <span className="text-sm">
            <span className="font-medium">Customers must accept the terms</span>
            <span className="block text-muted-foreground">They see the terms when they next open the app and can't continue until they tap Accept. The date they accepted is recorded.</span>
          </span>
        </label>
        {(data.terms || data.privacy) && (
          <p className="flex flex-wrap gap-4 text-sm">
            {data.terms && <a className="text-primary inline-flex items-center gap-1" href={`${base}/terms${q}`} target="_blank" rel="noreferrer">Public terms page <ExternalLink className="h-3 w-3" /></a>}
            {data.privacy && <a className="text-primary inline-flex items-center gap-1" href={`${base}/privacy${q}`} target="_blank" rel="noreferrer">Public privacy page <ExternalLink className="h-3 w-3" /></a>}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => save.mutate(false)} disabled={!dirty || save.isPending}>
            Save (fix typos, no re-acceptance)
          </Button>
          <Button onClick={() => save.mutate(true)} disabled={save.isPending || (!terms.trim() && !privacy.trim())}>
            {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {require ? "Publish new version (customers accept again)" : "Publish new version"}
          </Button>
        </div>
      </div>
    </article>
  );
}
