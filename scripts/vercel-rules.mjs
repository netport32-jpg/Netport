/**
 * Answers "what would Vercel send for this address?" from vercel.json, for the kinds of rule this project uses.
 * Vercel's own tools cannot test rules that depend on the host name on a computer, and a mistake here would show
 * NetPort's website to an ISP's customers. Used by src/site/site.test.ts.
 */
const pattern = (source) =>
  new RegExp(
    `^${source
      .replace(/\/:(\w+)\*/g, "(?:/(?<$1>.*))?")
      .replace(/:(\w+)\(/g, "(?<$1>")
      .replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`,
  );
const hostIs = (list, host) => list.every((c) => c.type === "host" && new RegExp(`^(?:${c.value})$`).test(host));
const applies = (rule, host) => (!rule.has || hostIs(rule.has, host)) && (!rule.missing || !hostIs(rule.missing, host));
const fill = (to, groups = {}) => to.replace(/:(\w+)\*?/g, (_, name) => groups[name] ?? "").replace(/(?<!:)\/\//g, "/");

/** `files`: paths in the finished build, such as "/shell.html". */
export function answer(config, files, host, path) {
  const find = (rules) => {
    for (const rule of rules) {
      const m = applies(rule, host) && pattern(rule.source).exec(path);
      if (m) return fill(rule.destination, m.groups);
    }
  };
  const headers = {};
  for (const h of config.headers) if (applies(h, host) && pattern(h.source).test(path)) for (const { key, value } of h.headers) headers[key] = value;
  const moved = find(config.redirects);
  if (!moved && config.trailingSlash === false && path.length > 1 && path.endsWith("/")) return { status: 308, location: path.replace(/\/+$/, ""), headers };
  if (moved) return { status: 308, location: moved, headers };
  const file = (p) => [p, `${p}.html`, `${p.replace(/\/$/, "")}/index.html`].find((f) => files.has(f));
  const direct = file(path);
  if (direct) return { status: 200, file: direct, headers };
  const to = find(config.rewrites);
  if (to?.startsWith("https:")) return { status: 200, proxy: to, headers };
  const found = to && file(to);
  return found ? { status: 200, file: found, headers } : { status: 404, file: "/404.html", headers };
}
