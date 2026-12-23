import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, ArrowRight, BookOpen, Clock, Lightbulb, Search, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDate } from "@/lib/format";
import { DOC_CHAPTERS, docGuideBySlug, guidesFor, type DocAudience, type DocGuide } from "@/lib/isp-docs";

type Props = {
  audience: DocAudience;
  /** Base path without trailing slash, e.g. /admin/docs */
  basePath: string;
};

const text = (g: DocGuide) =>
  [g.title, g.summary, ...g.sections.flatMap((s) => [s.heading, s.intro ?? "", ...(s.steps ?? []), ...(s.points ?? []), s.tip ?? "", s.warn ?? ""]), ...(g.fixes ?? []).flatMap((f) => [f.problem, f.fix])]
    .join(" ")
    .toLowerCase();

/** The ISP's manual (admin) or NetPort's onboarding notes plus the same manual (platform). */
export function DocsHub({ audience, basePath }: Props) {
  const { slug } = useParams<{ slug?: string }>();
  const guide = slug ? docGuideBySlug(slug, audience) : undefined;

  if (slug && !guide) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">Guide not found</h1>
        <Button variant="outline" asChild>
          <Link to={basePath}>
            <ArrowLeft className="mr-1 h-4 w-4" /> All guides
          </Link>
        </Button>
      </div>
    );
  }
  return guide ? <GuideView guide={guide} audience={audience} basePath={basePath} /> : <GuideIndex audience={audience} basePath={basePath} />;
}

function GuideIndex({ audience, basePath }: Props) {
  const [q, setQ] = useState("");
  const all = guidesFor(audience);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? all.filter((g) => words.every((w) => text(g).includes(w))) : all;
  const chapters = DOC_CHAPTERS.filter((c) => shown.some((g) => g.chapter === c.id)).sort((a, b) =>
    audience === "platform" ? Number(b.id === "owner") - Number(a.id === "owner") : 0,
  );

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Help & guides</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {audience === "platform"
            ? "Notes for the NetPort team first, then the same manual ISPs see, to share while onboarding."
            : "Your NetPort manual: how each part works, step by step, and what to do when something goes wrong."}
        </p>
        <div className="relative max-w-md pt-2">
          <Search className="pointer-events-none absolute left-3 top-1/2 mt-1 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search, e.g. refund, paybill, outage"
            aria-label="Search the guides"
            className="pl-9"
          />
        </div>
      </header>

      {shown.length === 0 && (
        <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          Nothing matches “{q}”. Try another word
          {audience === "admin" && (
            <>
              , or{" "}
              <Link to="/admin/feedback-to-netport" className="font-medium text-primary hover:underline">
                ask NetPort
              </Link>
            </>
          )}
          .
        </p>
      )}

      {chapters.map((c) => (
        <section key={c.id} aria-labelledby={`ch-${c.id}`} className="space-y-3">
          <div>
            <h2 id={`ch-${c.id}`} className="text-base font-semibold">
              {c.title}
            </h2>
            <p className="text-sm text-muted-foreground">{c.blurb}</p>
          </div>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {shown
              .filter((g) => g.chapter === c.id)
              .map((g) => (
                <li key={g.slug}>
                  <Link
                    to={`${basePath}/${g.slug}`}
                    className="flex h-full flex-col rounded-xl border border-border/60 bg-card p-4 transition-colors hover:border-primary/40 hover:bg-primary-soft/30"
                  >
                    <span className="flex items-start gap-2 text-sm font-semibold text-foreground">
                      <BookOpen className="mt-0.5 h-4 w-4 flex-none text-primary" aria-hidden />
                      {g.title}
                    </span>
                    <span className="mt-2 flex-1 text-sm text-muted-foreground">{g.summary}</span>
                    <span className="mt-3 inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <Clock className="h-3 w-3" aria-hidden /> {g.minutes} min
                    </span>
                  </Link>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function GuideView({ guide, audience, basePath }: Props & { guide: DocGuide }) {
  const chapter = DOC_CHAPTERS.find((c) => c.id === guide.chapter);
  const siblings = guidesFor(audience).filter((g) => g.chapter === guide.chapter && g.slug !== guide.slug);
  // Platform staff aren't signed in to an ISP console, so a link into /admin would only bounce them.
  const where = audience === "admin" ? guide.where : undefined;

  return (
    <article className="mx-auto max-w-3xl space-y-8">
      <Button variant="ghost" size="sm" className="-ml-2" asChild>
        <Link to={basePath}>
          <ArrowLeft className="mr-1 h-4 w-4" /> All guides
        </Link>
      </Button>

      <header className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{chapter?.title}</p>
        <h1 className="text-2xl font-semibold tracking-tight">{guide.title}</h1>
        <p className="text-muted-foreground">{guide.summary}</p>
        <div className="flex flex-wrap items-center gap-3">
          {where && (
            <Button size="sm" asChild>
              <Link to={where.to}>
                {where.label} <ArrowRight className="ml-1 h-4 w-4" />
              </Link>
            </Button>
          )}
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Clock className="h-3.5 w-3.5" aria-hidden /> About {guide.minutes} min · checked {formatDate(guide.updated)}
          </span>
        </div>
      </header>

      {guide.sections.length > 2 && (
        <nav aria-label="In this guide" className="rounded-xl border bg-muted/30 p-4 text-sm">
          <p className="font-semibold">In this guide</p>
          <ol className="mt-2 grid gap-1 sm:grid-cols-2">
            {guide.sections.map((s, i) => (
              <li key={s.heading}>
                <a href={`#s-${i}`} className="text-muted-foreground hover:text-foreground hover:underline">
                  {s.heading}
                </a>
              </li>
            ))}
            {guide.fixes?.length ? (
              <li>
                <a href="#fixes" className="text-muted-foreground hover:text-foreground hover:underline">
                  Problems and fixes
                </a>
              </li>
            ) : null}
          </ol>
        </nav>
      )}

      {guide.sections.map((s, i) => (
        <section key={s.heading} id={`s-${i}`} className="scroll-mt-20 space-y-3">
          <h2 className="text-lg font-semibold">{s.heading}</h2>
          {s.intro && <p className="text-[15px] leading-relaxed">{s.intro}</p>}
          {s.steps && (
            <ol className="space-y-3">
              {s.steps.map((step, n) => (
                <li key={step} className="flex gap-3 text-[15px] leading-relaxed">
                  <span className="mt-0.5 grid h-6 w-6 flex-none place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                    {n + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          )}
          {s.points && (
            <ul className="list-disc space-y-2 pl-5 text-[15px] leading-relaxed marker:text-muted-foreground">
              {s.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {s.tip && (
            <p className="flex gap-2.5 rounded-lg border border-primary/25 bg-primary-soft/40 p-3 text-sm">
              <Lightbulb className="mt-0.5 h-4 w-4 flex-none text-primary" aria-hidden />
              <span>{s.tip}</span>
            </p>
          )}
          {s.warn && (
            <p className="flex gap-2.5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-none text-warning" aria-hidden />
              <span>{s.warn}</span>
            </p>
          )}
        </section>
      ))}

      {guide.fixes?.length ? (
        <section id="fixes" className="scroll-mt-20 space-y-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Wrench className="h-4 w-4 text-muted-foreground" aria-hidden /> Problems and fixes
          </h2>
          <div className="divide-y rounded-xl border">
            {guide.fixes.map((f) => (
              <details key={f.problem} className="group p-4 [&_summary::-webkit-details-marker]:hidden">
                <summary className="flex cursor-pointer list-none items-start justify-between gap-3 text-[15px] font-medium">
                  {f.problem}
                  <span className="mt-0.5 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden>
                    ›
                  </span>
                </summary>
                <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{f.fix}</p>
              </details>
            ))}
          </div>
        </section>
      ) : null}

      <footer className="space-y-4 border-t pt-6">
        {siblings.length > 0 && (
          <div>
            <p className="text-sm font-semibold">More in {chapter?.title}</p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {siblings.map((g) => (
                <li key={g.slug}>
                  <Link to={`${basePath}/${g.slug}`} className="inline-flex rounded-full border px-3 py-1 text-sm hover:bg-muted">
                    {g.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        {audience === "admin" && (
          <p className="text-sm text-muted-foreground">
            Still stuck, or is this guide out of date?{" "}
            <Link
              to={`/admin/feedback-to-netport?from=/admin/docs/${guide.slug}`}
              className="font-medium text-primary hover:underline"
            >
              Tell NetPort
            </Link>
          </p>
        )}
      </footer>
    </article>
  );
}
