// @ts-check
/**
 * Release gate for database changes (docs/RELEASE_AND_ROLLBACK.md). A migration runs on the live
 * database before the new version starts, and undoing a release leaves the database as it is, so
 * the version before must still run on it.
 *
 *   node scripts/release-check.mjs [base-ref]
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FOLDER = "backend/drizzle";
const REMOVES = /\b(?:drop\s+(?:table|column|schema|type)|rename\s+(?:to|column|constraint)|truncate)\b/i;
const REASON = /^--\s*release-check:\s*\S.{9,}$/im;
const withoutComments = (/** @type {string} */ sql) => sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "");

/**
 * @param {{ journal: { idx: number, when: number, tag: string }[], files: Record<string, string>, released: string[], changed: string[] }} m
 * @returns {string[]}
 */
export function migrationProblems({ journal, files, released, changed }) {
  const out = [];
  const listed = new Set(journal.map((e) => `${e.tag}.sql`));
  for (const name of Object.keys(files)) if (!listed.has(name)) out.push(`${name} is not in the journal, so it would never run`);
  journal.forEach((e, i) => {
    if (!(`${e.tag}.sql` in files)) out.push(`${e.tag} is in the journal but its file is missing`);
    if (i > 0 && e.when <= journal[i - 1].when) out.push(`${e.tag} must have a later "when" than ${journal[i - 1].tag}, or the live database skips it`);
  });
  for (const name of changed) {
    if (released.includes(name)) {
      out.push(`${name} is already released and must not change: write a new migration`);
      continue;
    }
    const sql = files[name];
    if (sql === undefined) continue;
    const code = withoutComments(sql).trim();
    if (/^(?:select\s+1\s*;?)?$/i.test(code)) out.push(`${name} is only a placeholder`);
    if (REMOVES.test(code) && !REASON.test(sql)) out.push(`${name} removes or renames something the running version may use. Do it one release later, or add a line "-- release-check: <why it is safe>"`);
  }
  return out;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64_000_000 }).split("\n").filter(Boolean);
  const names = readdirSync(join(root, FOLDER)).filter((f) => f.endsWith(".sql"));
  const files = Object.fromEntries(names.map((f) => [f, readFileSync(join(root, FOLDER, f), "utf8")]));
  const journal = JSON.parse(readFileSync(join(root, FOLDER, "meta/_journal.json"), "utf8")).entries;
  // A new branch has no version before it (all zeros).
  const given = process.argv[2];
  const base = given && !/^0+$/.test(given) ? given : "origin/main";
  const short = (/** @type {string[]} */ paths) => paths.map((p) => p.slice(FOLDER.length + 1));
  const released = short(git("ls-tree", "--name-only", base, `${FOLDER}/`).filter((f) => f.endsWith(".sql")));
  const edited = short(git("diff", "--name-only", base, "--", `${FOLDER}/*.sql`));
  // git diff leaves out files that are not committed yet.
  const changed = [...new Set([...edited, ...names.filter((f) => !released.includes(f))])];
  const problems = migrationProblems({ journal, files, released, changed });
  for (const p of problems) console.error(`- ${p}`);
  if (problems.length) process.exit(1);
  console.log(`Database changes are safe to release (${changed.length} new since ${base}).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
