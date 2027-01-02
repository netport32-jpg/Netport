import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { SiteHeader } from "@/components/landing/SiteHeader";
import { SiteFooter } from "@/components/landing/SiteFooter";
import { useLightPage } from "@/components/landing/useLightPage";
import { SITE } from "@/config/site";
import { TRIAL } from "@/config/pricing";
import { pageInfo } from "./pages";
import { useDropStaticCopy, useSiteHead } from "./head";

interface Props {
  path: string;
  heading: string;
  intro: ReactNode;
  children: ReactNode;
}

/** Frame of every public page under the home page: where you are, one heading, the words, one way in. */
export function SitePage({ path, heading, intro, children }: Props) {
  useSiteHead(path);
  useLightPage();
  useDropStaticCopy();
  const parent = path.startsWith("/guides/") ? pageInfo("/guides") : undefined;
  return (
    <div className="mk min-h-screen">
      <SiteHeader />
      <main id="main">
        <header className="mk-mist border-b border-[#dde1e4]">
          <div className="mk-wrap py-12 md:py-16">
            <nav aria-label="Breadcrumb" className="mk-muted text-sm">
              <Link to="/" className="hover:underline">
                Home
              </Link>{" "}
              <span aria-hidden="true">/</span>{" "}
              {parent && (
                <>
                  <Link to={parent.path} className="hover:underline">
                    {parent.crumb}
                  </Link>{" "}
                  <span aria-hidden="true">/</span>{" "}
                </>
              )}
              <span aria-current="page">{pageInfo(path)?.crumb}</span>
            </nav>
            <h1 className="mk-h2 mt-4 max-w-4xl">{heading}</h1>
            <div className="mk-lede mt-5 !max-w-3xl">{intro}</div>
          </div>
        </header>
        {children}
        <section aria-label="Start a trial" className="mk-cta">
          <div className="mk-wrap flex flex-wrap items-center justify-between gap-6 py-12">
            <div>
              <p className="mk-h3">Try it on one router</p>
              <p className="mt-1">
                {TRIAL.days} days free, every feature. No card. Questions first? Write to{" "}
                <a className="mk-link" href={`mailto:${SITE.salesEmail}`}>
                  {SITE.salesEmail}
                </a>
              </p>
            </div>
            <Link to={SITE.routes.signup} className="mk-btn mk-btn-ink">
              Start your free trial <span aria-hidden="true">→</span>
            </Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

/** One titled part of a page. */
export function Part({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <>
      <h2 id={id}>{title}</h2>
      {children}
    </>
  );
}

/** Readable column for the words of a page. */
export const Words = ({ children }: { children: ReactNode }) => (
  <div className="mk-wrap py-12 md:py-16">
    <article className="mk-legal max-w-3xl">{children}</article>
  </div>
);
