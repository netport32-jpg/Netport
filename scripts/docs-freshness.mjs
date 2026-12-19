// @ts-check
/**
 * Docs freshness check (MASTER_PLAN S10). Fails when a change touches product code whose guide or
 * doc was left alone. The map is docs/freshness.json:
 *   { "rules": [{ "area": "…", "code": ["glob"], "docs": ["glob"] }] }
 * A rule passes when any of its docs changed too. If the docs really don't need a change, say why
 * in a commit message: `Docs-not-needed: renamed an internal function`.
 *
 *   node scripts/docs-freshness.mjs <base-ref> [head-ref]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

/** `**` = any depth, `*` = within one folder. @param {string} glob */
export function toRegExp(glob) {
  const body = glob
    .split(/(\*\*\/|\*\*|\*)/)
    .map((p) => (p === "**/" ? "(?:.*/)?" : p === "**" ? ".*" : p === "*" ? "[^/]*" : p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${body}$`);
}

const isTest = (/** @type {string} */ f) => /\.(spec|test|e2e-spec)\.[jt]sx?$/.test(f) || f.includes("/__snapshots__/");
const hits = (/** @type {string[]} */ files, /** @type {string[]} */ globs) => files.filter((f) => globs.some((g) => toRegExp(g).test(f)));

/**
 * @param {string[]} changed
 * @param {{ area: string, code: string[], docs: string[] }[]} rules
 */
export function staleDocs(changed, rules) {
  const code = changed.filter((f) => !isTest(f));
  return rules
    .map((r) => ({ ...r, files: hits(code, r.code) }))
    .filter((r) => r.files.length > 0 && hits(changed, r.docs).length === 0)
    .map((r) => ({ area: r.area, docs: r.docs, files: r.files }));
}

/** The reason given in a commit message, or null. @param {string} log */
export function waiver(log) {
  return /^Docs-not-needed:[ \t]*(\S.{4,})$/im.exec(log)?.[1].trim() ?? null;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const [base, head = "HEAD"] = process.argv.slice(2);
  if (!base) {
    console.error("Usage: node scripts/docs-freshness.mjs <base-ref> [head-ref]");
    process.exit(2);
  }
  const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64_000_000 });
  const { rules } = JSON.parse(readFileSync(join(root, "docs/freshness.json"), "utf8"));
  const missing = rules.flatMap((/** @type {{docs: string[]}} */ r) => r.docs).filter((/** @type {string} */ d) => !d.includes("*") && !existsSync(join(root, d)));
  if (missing.length) {
    console.error(`docs/freshness.json names files that don't exist: ${missing.join(", ")}`);
    process.exit(1);
  }
  const range = `${base}...${head}`;
  const changed = git("diff", "--name-only", range).split("\n").filter(Boolean);
  const stale = staleDocs(changed, rules);
  if (!stale.length) return console.log(`Docs are up to date (${changed.length} files changed).`);
  const why = waiver(git("log", "--format=%B", `${base}..${head}`));
  if (why) return console.log(`Docs not updated for ${stale.map((s) => s.area).join(", ")}: ${why}`);
  for (const s of stale) {
    console.error(`\n${s.area}: code changed, docs didn't.`);
    for (const f of s.files.slice(0, 5)) console.error(`  changed: ${f}`);
    if (s.files.length > 5) console.error(`  and ${s.files.length - 5} more`);
    console.error(`  update one of: ${s.docs.join(", ")}`);
  }
  console.error("\nIf no doc needs a change, add a line to a commit message: Docs-not-needed: <reason>");
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
