import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useDropStaticCopy, useSiteHead } from "@/site/head";
import { SiteHeader } from "./SiteHeader";
import { SiteFooter } from "./SiteFooter";
import { useLightPage } from "./useLightPage";
import { SITE, companyLine, legalLinks } from "@/config/site";

interface LegalLayoutProps {
  title: string;
  updated: string;
  /** One line under the title: who this is for. */
  intro?: ReactNode;
  summary: ReactNode;
  /** Section anchors for the "On this page" list: [id, label]. */
  toc?: [string, string][];
  /** Not in force: shown to the NetPort team only, with a clear mark that also prints. */
  draft?: boolean;
  children: ReactNode;
}

/** Highlights the section being read in the side list. */
function useActiveSection(ids: string[]) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (!ids.length || typeof IntersectionObserver === "undefined") return;
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = ids.find((id) => seen.get(id));
        if (first) setActive(first);
      },
      { rootMargin: "-90px 0px -65% 0px" },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [ids]);
  return active;
}

/** Shared shell for /legal/* pages: plain words first, the full text after, contents alongside on wide screens. */
export function LegalLayout({ title, updated, intro, summary, toc, draft, children }: LegalLayoutProps) {
  useLightPage(`${title} · ${SITE.name}`);
  useSiteHead(useLocation().pathname);
  useDropStaticCopy();
  useEffect(() => {
    if (!window.location.hash) window.scrollTo(0, 0);
  }, [title]);
  const active = useActiveSection((toc ?? []).map(([id]) => id));

  return (
    <div className="mk min-h-screen">
      <SiteHeader />
      <main id="main">
        {draft && (
          <p role="note" className="border-b border-[#f0d24a] bg-[#fff8cc] px-4 py-3 text-center text-sm font-semibold text-[#14171a]">
            Draft for the lawyer. It does not apply yet, and only the NetPort team can open it.
          </p>
        )}
        <header className="mk-mist border-b border-[#dde1e4]">
          <div className="mk-wrap py-12 md:py-16">
            <nav aria-label="Breadcrumb" className="mk-muted text-sm">
              <Link to="/" className="hover:underline">
                Home
              </Link>{" "}
              <span aria-hidden="true">/</span> Legal
            </nav>
            <h1 className="mk-h2 mt-4">{title}</h1>
            {intro && <p className="mk-lede mt-4 max-w-2xl">{intro}</p>}
            <div className="mk-muted mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <span>{draft ? "Not in force yet" : `Last updated ${updated}`}</span>
              <span className="flex flex-wrap gap-x-4 gap-y-1">
                {legalLinks().map((l) => (
                  <Link key={l.to} to={l.to} className="mk-link !font-medium">
                    {l.label}
                  </Link>
                ))}
              </span>
              <button type="button" onClick={() => window.print()} className="mk-link !font-medium print:hidden">
                Print or save as PDF
              </button>
            </div>
          </div>
        </header>

        <div className="mk-wrap grid gap-12 py-12 md:py-16 lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-16">
          {toc && (
            <nav aria-label="On this page" className="print:hidden lg:sticky lg:top-24 lg:max-h-[calc(100vh-7rem)] lg:self-start lg:overflow-y-auto">
              <p className="text-sm font-bold uppercase tracking-wider">On this page</p>
              <ol className="mt-4 grid gap-0.5 text-[0.9375rem] max-lg:sm:grid-cols-2">
                {toc.map(([id, label], i) => (
                  <li key={id}>
                    <a
                      href={`#${id}`}
                      aria-current={active === id ? "location" : undefined}
                      className="flex gap-2 rounded-md px-2 py-1.5 text-[#3a4149] hover:bg-[#f1f4f5] aria-[current=location]:bg-[#fff8cc] aria-[current=location]:font-semibold aria-[current=location]:text-[#14171a]"
                    >
                      <span className="mk-muted w-5 flex-none tabular-nums">{i + 1}.</span>
                      {label}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
          )}

          <div className="min-w-0 max-w-3xl">
            <section aria-label="In short" className="rounded-2xl bg-[#fff8cc] p-6 shadow-[inset_0_0_0_1px_#f0d24a] md:p-8">
              <p className="text-sm font-bold uppercase tracking-wider text-[#8a6d00]">In short</p>
              <div className="mt-3 text-[1rem] leading-relaxed [&_li]:pl-1 [&_ul]:mt-1 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">{summary}</div>
            </section>

            <article className="mk-legal mt-12">{children}</article>
            {companyLine() && <p className="mk-muted mt-10 text-sm">{companyLine()}</p>}

            <aside className="mt-16 rounded-2xl bg-[#14171a] p-6 text-white md:p-8 print:hidden">
              <p className="mk-h3">Questions about this page?</p>
              <p className="mt-2 text-[#bcc3ca]">
                Write to{" "}
                <a className="mk-link text-white" href={`mailto:${SITE.privacyEmail}`}>
                  {SITE.privacyEmail}
                </a>{" "}
                for privacy and data, or{" "}
                <a className="mk-link text-white" href={`mailto:${SITE.supportEmail}`}>
                  {SITE.supportEmail}
                </a>{" "}
                for anything else. A person reads every message.
              </p>
            </aside>
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
