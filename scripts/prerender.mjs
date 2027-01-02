/**
 * Runs after `vite build`. Writes every public page of netport.co.ke as a full HTML page, so search engines,
 * link previews and slow phones get the words at once instead of an empty page.
 *
 *   dist/shell.html         the plain app page, for the console, sign-in and every ISP's own address
 *   dist/_site/*.html       NetPort's public pages; vercel.json serves them on netport.co.ke only
 *   dist/_site/sitemap.xml  and robots.txt, for the same address only
 *   dist/404.html           a real "not found" answer
 *
 * There is no dist/index.html on purpose: a file always wins over Vercel's rules, and "/" must differ by address.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "dist");
const temp = path.join(root, "dist-ssr");

await build({
  root,
  logLevel: "warn",
  build: { ssr: "src/site/render.tsx", outDir: "dist-ssr", emptyOutDir: true, rollupOptions: { input: "src/site/render.tsx", output: { entryFileNames: "render.mjs" } } },
});
const { renderPages, sitemap, robots } = await import(pathToFileURL(path.join(temp, "render.mjs")).href);

/** The owner can change prices at any time: use today's. The page asks again when it is opened. */
async function pricing() {
  const api = process.env.VITE_API_URL ?? process.env.VITE_API_BASE_URL;
  if (!api) return null;
  try {
    const answer = await fetch(`${api.replace(/\/+$/, "")}/public/pricing`, { signal: AbortSignal.timeout(5000) });
    const body = answer.ok ? await answer.json() : null;
    return typeof body?.pppoeRateKes === "number" ? body : null;
  } catch {
    return null;
  }
}

const shell = await readFile(path.join(dist, "index.html"), "utf8");
for (const mark of ["<title>NetPort</title>", "<!--site-head-->", "<!--site-body-->", '<div id="root"></div>'])
  if (!shell.includes(mark)) throw new Error(`index.html no longer has ${mark}, which the public pages are built from`);

// The site's styles are loaded by the app later; a page that is readable at once needs them at once.
const manifest = JSON.parse(await readFile(path.join(dist, ".vite/manifest.json"), "utf8"));
const css = new Set();
const seen = new Set();
(function collect(key) {
  if (seen.has(key)) return;
  seen.add(key);
  for (const file of manifest[key]?.css ?? []) css.add(file);
  for (const next of manifest[key]?.imports ?? []) collect(next);
})(Object.keys(manifest).find((k) => k.endsWith("components/landing/SiteHeader.tsx") || k.endsWith("site/ProductPages.tsx")));
const styles = [...css].filter((f) => !shell.includes(f)).map((f) => `<link rel="stylesheet" href="/${f}" />`);
if (!styles.length) throw new Error("The public website's styles were not found in the build");

const staging = process.env.VITE_APP_ENV === "staging";
const write = async (file, text) => {
  const to = path.join(dist, file);
  await mkdir(path.dirname(to), { recursive: true });
  await writeFile(to, text);
};

const pages = renderPages(await pricing());
for (const page of pages) {
  const words = page.body.replace(/<[^>]+>/g, " ").split(/\s+/).length;
  if (!/<h1[\s>]/.test(page.body) || words < 120) throw new Error(`${page.path} came out empty (${words} words)`);
  const html = shell
    .replace("<title>NetPort</title>", () => `<title>${page.title}</title>`)
    .replace("<!--site-head-->", () => [...styles, staging ? page.head.replace("index, follow", "noindex, nofollow") : page.head].join("\n    "))
    .replace("<!--site-body-->", () => `<style>#static ~ #root { display: none }</style>\n    <div id="static">${page.body}</div>`);
  await write(`_site/${page.path === "/" ? "home" : page.path.slice(1)}.html`, html);
}
await write("_site/sitemap.xml", sitemap());
await write("_site/robots.txt", staging ? "User-agent: *\nDisallow: /\n" : robots());
await write(
  "404.html",
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Page not found</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-content: center; text-align: center; padding: 24px; font: 17px/1.6 system-ui, "Segoe UI", sans-serif; color: #14171a; background: #fff }
      h1 { font-size: 2rem; margin: 0 0 8px }
      a { color: inherit; font-weight: 600 }
    </style>
  </head>
  <body>
    <main>
      <h1>Page not found</h1>
      <p>This address is wrong, or the page has moved.</p>
      <p><a href="/">Go to the home page</a></p>
    </main>
  </body>
</html>
`,
);
await write("shell.html", shell.replace("    <!--site-head-->\n", "").replace("    <!--site-body-->\n", ""));
await rm(path.join(dist, "index.html"));
await rm(path.join(dist, ".vite"), { recursive: true, force: true });
await rm(temp, { recursive: true, force: true });
console.log(`✓ ${pages.length} public pages written`);
// The app listens for its other browser tabs (src/lib/api.ts), which would keep this step open for ever.
process.exit(0);
