import { useEffect, useLayoutEffect } from "react";
import { pageInfo, pageUrl, SITE_URL } from "./pages";

const meta = (name: string) => document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);

/** Leaves a title alone that another page has already set. */
const plainTitle = (ours: string) => {
  if (document.title === ours) document.title = "NetPort";
};

/**
 * Title, description and address of a public page when someone moves to it inside the site. A page opened
 * directly already has them in its HTML. Leaving the page takes them away again, so that nothing of NetPort's
 * advertising stays on a sign-in screen.
 */
export function useSiteHead(path: string) {
  const page = pageInfo(path);
  useEffect(() => {
    if (!page) return;
    document.title = page.title;
    let description = meta("description");
    if (!description) {
      description = document.createElement("meta");
      description.name = "description";
      document.head.append(description);
    }
    description.content = page.description;
    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement("link");
      canonical.rel = "canonical";
      document.head.append(canonical);
    }
    canonical.href = page.path === "/" ? `${SITE_URL}/` : pageUrl(page.path);
    return () => {
      plainTitle(page.title);
      description.remove();
      canonical.remove();
    };
  }, [page]);
}

/** Title for a page that is not in the list, such as sign-in. */
export function usePageTitle(title: string | null) {
  useEffect(() => {
    if (!title) return;
    document.title = title;
    return () => plainTitle(title);
  }, [title]);
}

/** Tells search engines that this address holds nothing. */
export function useNoIndex() {
  useEffect(() => {
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex";
    document.head.append(robots);
    return () => robots.remove();
  }, []);
}

/**
 * A public page arrives with its words already in it (#static), so that it can be read before the app has
 * loaded and by search engines that run no scripts. The app draws the same page behind it, then calls this.
 */
export const dropStaticCopy = () => document.getElementById("static")?.remove();

// The build step draws these pages without a browser, where a layout effect only causes a warning.
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function useDropStaticCopy() {
  useBeforePaint(dropStaticCopy, []);
}
