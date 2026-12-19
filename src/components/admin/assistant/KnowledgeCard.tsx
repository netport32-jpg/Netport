import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BookOpen, FileText, Globe, Loader2, RefreshCw, Search, Trash2, Type, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { knowledgeApi, type KnowledgeSource } from "@/lib/s9-api";
import { cn } from "@/lib/utils";

type Mode = "url" | "file" | "text";

const MODES: { id: Mode; label: string; icon: typeof Globe }[] = [
  { id: "url", label: "Website page", icon: Globe },
  { id: "file", label: "Document", icon: Upload },
  { id: "text", label: "Type it in", icon: Type },
];

const KIND_ICON = { url: Globe, file: FileText, text: Type } as const;

/**
 * AI assistant → What it knows. The ISP teaches the assistant from its website, documents
 * (PDF, Word, text) or typed notes; the assistant searches these before answering general
 * questions such as prices, coverage and opening hours.
 */
export function KnowledgeCard({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["assistant-knowledge"], queryFn: knowledgeApi.list, enabled: canManage });
  const [mode, setMode] = useState<Mode>("url");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [question, setQuestion] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const done = (s: KnowledgeSource) => {
    qc.invalidateQueries({ queryKey: ["assistant-knowledge"] });
    toast.success(`Added “${s.title}”. The assistant can use it now.`);
  };
  const add = useMutation({
    mutationFn: async (input: { mode: Mode; file?: File }) =>
      input.mode === "url" ? knowledgeApi.addUrl(url.trim()) : input.mode === "file" ? knowledgeApi.addFile(input.file!) : knowledgeApi.addText(title.trim(), body.trim()),
    onSuccess: (s) => {
      done(s);
      setUrl("");
      setTitle("");
      setBody("");
      if (fileRef.current) fileRef.current.value = "";
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const refresh = useMutation({
    mutationFn: knowledgeApi.refresh,
    onSuccess: () => (qc.invalidateQueries({ queryKey: ["assistant-knowledge"] }), toast.success("Page read again")),
    onError: (err) => (qc.invalidateQueries({ queryKey: ["assistant-knowledge"] }), toast.error(errorMessage(err))),
  });
  const remove = useMutation({
    mutationFn: knowledgeApi.remove,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["assistant-knowledge"] }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const search = useMutation({ mutationFn: () => knowledgeApi.search(question.trim()), onError: (err) => toast.error(errorMessage(err)) });

  if (!canManage) return null;
  const sources = list.data?.sources ?? [];
  const used = list.data ? Math.round((list.data.totalChars / list.data.maxChars) * 100) : 0;

  return (
    <section className="space-y-5 rounded-xl border border-border bg-card p-5 shadow-xs" aria-labelledby="kb-title">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          <BookOpen className="h-5 w-5" aria-hidden />
        </span>
        <div>
          <h2 id="kb-title" className="font-semibold">What your assistant knows</h2>
          <p className="text-sm text-muted-foreground">
            Give it your price list, coverage areas, FAQs or terms. It answers from these, and says it will check with your team when they don't cover a question.
          </p>
        </div>
      </div>

      <div>
        <div role="tablist" aria-label="Add knowledge from" className="inline-flex rounded-lg border border-border p-1">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={mode === m.id}
              onClick={() => setMode(m.id)}
              className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium", mode === m.id ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
            >
              <m.icon className="h-4 w-4" aria-hidden />
              {m.label}
            </button>
          ))}
        </div>

        <div className="mt-3" role="tabpanel">
          {mode === "url" && (
            <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => (e.preventDefault(), add.mutate({ mode: "url" }))}>
              <Label htmlFor="kb-url" className="sr-only">Web page address</Label>
              <Input id="kb-url" type="url" inputMode="url" placeholder="https://yourisp.co.ke/packages" value={url} onChange={(e) => setUrl(e.target.value)} required />
              <Button type="submit" disabled={add.isPending || !url.trim()}>
                {add.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Read page
              </Button>
            </form>
          )}
          {mode === "url" && <p className="mt-1.5 text-xs text-muted-foreground">One page at a time, for example your packages page and your FAQ page. Use “Read again” when prices change.</p>}

          {mode === "file" && (
            <div className="space-y-1.5">
              <Label htmlFor="kb-file">PDF, Word (.docx), text or CSV, up to 5 MB</Label>
              <Input
                id="kb-file"
                ref={fileRef}
                type="file"
                accept=".pdf,.docx,.txt,.md,.csv,.html,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/csv"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) add.mutate({ mode: "file", file: f });
                }}
                disabled={add.isPending}
              />
              <p className="text-xs text-muted-foreground">Scanned PDFs (photos of pages) have no text to read; type the key facts in instead.</p>
            </div>
          )}

          {mode === "text" && (
            <form className="space-y-2" onSubmit={(e) => (e.preventDefault(), add.mutate({ mode: "text" }))}>
              <div className="space-y-1.5">
                <Label htmlFor="kb-title-in">Title</Label>
                <Input id="kb-title-in" value={title} maxLength={120} placeholder="e.g. Installation and relocation" onChange={(e) => setTitle(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kb-body">What customers should know</Label>
                <Textarea
                  id="kb-body"
                  rows={6}
                  value={body}
                  placeholder={"Installation takes 2 working days after payment.\nRelocation within our areas costs KES 1,000.\nWe don't install on Sundays."}
                  onChange={(e) => setBody(e.target.value)}
                  required
                />
              </div>
              <Button type="submit" disabled={add.isPending || title.trim().length < 2 || body.trim().length < 20}>
                {add.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add
              </Button>
            </form>
          )}
        </div>
      </div>

      {list.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : sources.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
          Nothing yet. Start with your packages page: it is the question customers ask most.
        </p>
      ) : (
        <div>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {sources.map((s) => {
              const Icon = KIND_ICON[s.kind];
              return (
                <li key={s.id} className="flex items-center gap-3 p-3">
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{s.title}</p>
                    <p className={cn("truncate text-xs", s.status === "failed" ? "text-danger" : "text-muted-foreground")}>
                      {s.status === "failed" ? s.error : `${s.url ? `${new URL(s.url).hostname} · ` : ""}${Math.max(1, Math.round(s.chars / 1800))} page${s.chars > 2700 ? "s" : ""} of text`}
                    </p>
                  </div>
                  {s.kind === "url" && (
                    <Button variant="ghost" size="sm" onClick={() => refresh.mutate(s.id)} disabled={refresh.isPending} aria-label={`Read ${s.title} again`}>
                      <RefreshCw className={cn("h-4 w-4", refresh.isPending && refresh.variables === s.id && "animate-spin")} aria-hidden />
                      <span className="ml-1.5 hidden sm:inline">Read again</span>
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => window.confirm(`Remove “${s.title}”? The assistant will stop using it.`) && remove.mutate(s.id)}
                    aria-label={`Remove ${s.title}`}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
          <p className="mt-1.5 text-xs text-muted-foreground">{used}% of the space used.</p>
        </div>
      )}

      {sources.length > 0 && (
        <div className="space-y-2 rounded-lg bg-muted/50 p-3">
          <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), question.trim().length > 1 && search.mutate())}>
            <Label htmlFor="kb-try" className="sr-only">Try a customer question</Label>
            <Input id="kb-try" placeholder="Try a question, e.g. how much is 10 Mbps?" value={question} onChange={(e) => setQuestion(e.target.value)} />
            <Button type="submit" variant="outline" disabled={search.isPending}>
              <Search className="mr-1.5 h-4 w-4" aria-hidden />Check
            </Button>
          </form>
          {search.data &&
            (search.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing found. The assistant would say it will check with your team. Add something that answers this.</p>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">The assistant would read this before answering:</p>
                {search.data.slice(0, 2).map((h, i) => (
                  <blockquote key={i} className="rounded-md border border-border bg-card p-2 text-sm">
                    <span className="block text-xs font-semibold text-muted-foreground">{h.title}</span>
                    <span className="line-clamp-4 whitespace-pre-line">{h.content}</span>
                  </blockquote>
                ))}
              </div>
            ))}
        </div>
      )}
    </section>
  );
}
