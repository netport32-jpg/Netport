import { Link, useParams } from "react-router-dom";
import { ArrowLeft, BookOpen, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { ISP_DOC_GUIDES, docGuideBySlug, type DocAudience } from "@/lib/isp-docs";

type Props = {
  audience: DocAudience;
  /** Base path without trailing slash, e.g. /admin/docs */
  basePath: string;
};

export function DocsHub({ audience, basePath }: Props) {
  const { slug } = useParams<{ slug?: string }>();
  const guide = slug ? docGuideBySlug(slug) : undefined;

  if (slug && !guide) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">Guide not found</h1>
        <Button variant="outline" asChild>
          <Link to={basePath}><ArrowLeft className="mr-1 h-4 w-4" /> Back to docs</Link>
        </Button>
      </div>
    );
  }

  if (guide) {
    return (
      <article className="mx-auto max-w-2xl space-y-6">
        <Button variant="ghost" size="sm" className="-ml-2" asChild>
          <Link to={basePath}><ArrowLeft className="mr-1 h-4 w-4" /> All guides</Link>
        </Button>
        <header>
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {audience === "platform" ? "ISP onboarding" : "Operations guide"}
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{guide.title}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{guide.summary}</p>
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Clock className="h-3.5 w-3.5" /> ~{guide.minutes} min · updated {formatDate(guide.updated)}
          </p>
        </header>
        {guide.sections.map((s) => (
          <section key={s.heading} className="space-y-2">
            <h2 className="text-base font-semibold">{s.heading}</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
              {s.body.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        ))}
      </article>
    );
  }

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Documentation</h1>
        <p className="text-sm text-muted-foreground">
          {audience === "platform"
            ? "Guides you can share while onboarding ISPs onto NetPort. Prefer Paybill messaging."
            : "Operational guides for your ISP team — Paybill, routers, imports, and go-live."}
        </p>
      </header>

      <ul className="grid gap-3 sm:grid-cols-2">
        {ISP_DOC_GUIDES.map((g) => (
          <li key={g.slug}>
            <Link
              to={`${basePath}/${g.slug}`}
              className="flex h-full flex-col rounded-xl border border-border/60 bg-card p-4 transition-colors hover:border-primary/40 hover:bg-primary-soft/30"
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <BookOpen className="h-4 w-4 text-primary" />
                {g.title}
              </span>
              <span className="mt-2 flex-1 text-sm text-muted-foreground">{g.summary}</span>
              <span className="mt-3 text-xs text-muted-foreground">~{g.minutes} min</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
