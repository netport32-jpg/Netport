import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { SiteHeader } from "./SiteHeader";
import { SiteFooter } from "./SiteFooter";
import { useLightPage } from "./useLightPage";
import { SITE } from "@/config/site";

interface LegalLayoutProps {
  title: string;
  updated: string;
  summary: ReactNode;
  /** Section anchors for the "On this page" list: [id, label]. */
  toc?: [string, string][];
  children: ReactNode;
}

/** Shared shell for /legal/* pages. Body copy uses the `legal-prose` rules below. */
export function LegalLayout({ title, updated, summary, toc, children }: LegalLayoutProps) {
  useLightPage(`${title} · ${SITE.name}`);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [title]);

  return (
    <div className="mk min-h-screen">
      <SiteHeader />
      <main id="main" className="container max-w-3xl py-14 md:py-20">
        <nav aria-label="Breadcrumb" className="text-sm text-muted-foreground">
          <Link to="/" className="hover:text-foreground">
            Home
          </Link>{" "}
          <span aria-hidden="true">/</span> Legal
        </nav>
        <h1 className="mt-4 font-display text-display-sm font-medium md:text-display-md">{title}</h1>
        <p className="mt-3 text-sm text-muted-foreground">Last updated {updated}</p>
        <div className="mt-8 rounded-xl border bg-card p-5 text-[15px] leading-relaxed md:p-6">{summary}</div>
        {toc && (
          <nav aria-label="On this page" className="mt-8 rounded-xl border p-5 text-sm">
            <p className="font-semibold">On this page</p>
            <ol className="mt-3 grid list-decimal gap-x-8 gap-y-1.5 pl-5 sm:grid-cols-2">
              {toc.map(([id, label]) => (
                <li key={id}>
                  <a href={`#${id}`} className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                    {label}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        )}
        <article
          className="mt-10 space-y-4 text-[15px] leading-relaxed text-foreground/90 [&_a]:font-medium [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4 [&_h2]:mt-12 [&_h2]:scroll-mt-24 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-foreground [&_h3]:mt-6 [&_h3]:font-semibold [&_li]:pl-1 [&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5 [&_table]:w-full [&_table]:border-collapse [&_table]:text-sm [&_th]:border-b [&_th]:py-2 [&_th]:pr-3 [&_th]:text-left [&_th]:align-top [&_th]:font-semibold [&_td]:border-b [&_td]:py-2 [&_td]:pr-3 [&_td]:align-top"
        >
          {children}
        </article>
      </main>
      <SiteFooter />
    </div>
  );
}
