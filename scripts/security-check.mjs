// @ts-check
/**
 * Release check for leaked secrets, risky code and unsafe packages (docs/RELEASE_AND_ROLLBACK.md).
 * Any finding stops the release. Nothing is sent anywhere except package names to the npm registry.
 *
 *   node scripts/security-check.mjs [base-ref] [--no-packages]
 *
 * Secrets are looked for in every tracked file and in every line added since base-ref, because a
 * secret that was added and then removed is still in the history for anyone to read.
 * A line that is safe says why: `security-check: <reason>` on the line itself or the one above.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SECRETS = [
  ["private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["Paystack, Stripe or Flutterwave live key", /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}|\bFLWSECK-[A-Za-z0-9]{12,}/],
  ["Google key", /\bAIza[0-9A-Za-z_-]{35}\b|\bGOCSPX-[A-Za-z0-9_-]{20,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ["Amazon key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["Resend key", /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/],
  ["Render key", /\brnd_[A-Za-z0-9]{24,}/],
  ["Africa's Talking key", /\batsk_[a-f0-9]{40,}/i],
  ["Anthropic or OpenAI key", /\bsk-(?:ant-|proj-)[A-Za-z0-9_-]{30,}/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{20,}/],
  ["database address with a password", /\bpostgres(?:ql)?:\/\/[^\s:@/'"`$<{]+:(?!password|netport|[^@]*(?:example|\*\*\*))[^\s@'"`$<{]{12,}@[a-z0-9.-]+\.[a-z]{2,}/i],
];

/** Only for our own code. Tests may do odd things on purpose. */
const RISKY = [
  ["runs text as code", /\beval\s*\(|\bnew Function\s*\(/],
  ["turns certificate checks off", /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/],
  ["puts raw HTML on the page", /dangerouslySetInnerHTML|\.(?:inner|outer)HTML\s*=(?!=)|insertAdjacentHTML\s*\(|document\.write\s*\(/],
  ["puts unchecked text in SQL", /\bsql\.raw\s*\(\s*(?!['"]|`[^`$]*`)/],
  ["runs a shell command", /\bexecSync\s*\(|\bchild_process\b.*\bexec\b|shell\s*:\s*true/],
  ["accepts any token signature", /algorithms\s*:\s*\[[^\]]*['"]none['"]/i],
];

const OWN_CODE = /^(?:src|backend\/src|hub\/service)\/.+\.(?:ts|tsx|js|mjs)$/;
const TESTS = /\.(?:spec|test)\.[tj]sx?$|\/test\//;
const REASON = /security-check:\s*\S.{9,}/;
/** Files that should never be in the repository at all. */
const NEVER = /(?:^|\/)\.env(?:\.(?!example|sample)[^/]+)?$|\.(?:pem|p12|pfx|keystore|jks)$|(?:^|\/)id_(?:rsa|ed25519)$/;

/** @param {string} path @param {string} text @returns {string[]} */
export function problemsIn(path, text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  const own = OWN_CODE.test(path) && !TESTS.test(path);
  lines.forEach((line, i) => {
    if (REASON.test(line) || REASON.test(lines[i - 1] ?? "")) return;
    // What was found is never printed: these logs are public.
    for (const [what, re] of SECRETS) if (/** @type {RegExp} */ (re).test(line)) out.push(`${path}:${i + 1} looks like a ${what}`);
    if (own) for (const [what, re] of RISKY) if (/** @type {RegExp} */ (re).test(line.replace(/^\s*(?:\/\/|\/?\*).*$/, ""))) out.push(`${path}:${i + 1} ${what}`);
  });
  return out;
}

/** @param {string[]} paths @returns {string[]} */
export const neverCommitted = (paths) => paths.filter((p) => NEVER.test(p)).map((p) => `${p} must not be in the repository`);

/** Added lines of a `git log -p`, for secrets that were removed again. @param {string} log @returns {string[]} */
export function problemsInHistory(log) {
  const out = new Set();
  let path = "";
  let commit = "";
  for (const line of log.split("\n")) {
    if (line.startsWith("commit ")) commit = line.slice(7, 15);
    else if (line.startsWith("+++ ")) path = line.slice(6);
    else if (line.startsWith("+") && !REASON.test(line)) for (const [what, re] of SECRETS) if (/** @type {RegExp} */ (re).test(line)) out.add(`${path} in commit ${commit} looks like it held a ${what}`);
  }
  return [...out];
}

/** @param {{ vulnerabilities?: Record<string, { severity: string, name: string }> }} report @returns {string[]} */
export const unsafePackages = (report) =>
  Object.values(report.vulnerabilities ?? {})
    .filter((v) => v.severity === "high" || v.severity === "critical")
    .map((v) => `package ${v.name} has a known ${v.severity} problem: run npm audit`);

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const given = args.find((a) => !a.startsWith("--"));
  const base = given && !/^0+$/.test(given) ? given : "origin/main";
  const git = (/** @type {string[]} */ ...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", maxBuffer: 512_000_000 });
  const files = git("ls-files", "--cached", "--others", "--exclude-standard").split("\n").filter(Boolean);
  const problems = neverCommitted(files);
  for (const f of files) {
    const full = join(root, f);
    const size = statSync(full, { throwIfNoEntry: false })?.size ?? 0;
    if (!size || size > 3_000_000) continue;
    const bytes = readFileSync(full);
    if (bytes.subarray(0, 8000).includes(0)) continue;
    problems.push(...problemsIn(f, bytes.toString("utf8")));
  }
  problems.push(...problemsInHistory(git("log", "-p", "--no-color", "--unified=0", `${base}..HEAD`)));
  if (!args.includes("--no-packages")) {
    for (const dir of [".", "backend"]) {
      const r = spawnSync("npm audit --omit=dev --json", { cwd: join(root, dir), encoding: "utf8", shell: true, maxBuffer: 64_000_000 });
      let report;
      try {
        report = JSON.parse(r.stdout);
      } catch {
        report = {};
      }
      // No answer is not a pass.
      if (!report.metadata) problems.push(`packages in ${dir} could not be checked: try again`);
      else problems.push(...unsafePackages(report));
    }
  }
  for (const p of problems) console.error(`- ${p}`);
  if (problems.length) process.exit(1);
  console.log(`No leaked secrets, risky code or unsafe packages (${files.length} files).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
