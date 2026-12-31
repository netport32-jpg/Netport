/**
 * RouterOS versions and update status (§29.1). Pure.
 * Versions look like "7.25.3", "7.16", "7.17rc2", "7.15beta4"; heartbeats send "7.16.2 (stable)".
 */
export interface RosVersion {
  major: number;
  minor: number;
  patch: number;
  /** Pre-release rank: beta < rc < final. */
  pre: number;
  raw: string;
}

const PRE_RANK = { beta: 1, rc: 2 } as const;
const FINAL = 1_000_000;

export function parseVersion(input: string | null | undefined): RosVersion | null {
  const raw = (input ?? '').trim().split(/\s+/)[0];
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?(?:(beta|rc)(\d+))?$/.exec(raw);
  if (!m) return null;
  const pre = m[4] ? PRE_RANK[m[4] as keyof typeof PRE_RANK] * 1000 + Number(m[5]) : FINAL;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0), pre, raw };
}

/** <0, 0, >0 like a comparator; unparseable sorts first. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch || x.pre - y.pre;
}

export const sameVersion = (a: string | null | undefined, b: string | null | undefined) => !!parseVersion(a) && compareVersions(a, b) === 0;

/** "7.25.3 1796645366" (MikroTik's NEWESTa7.<channel>) → version + release time. */
export function parseNewest(text: string): { version: string; releasedAt: Date | null } | null {
  const [version, stamp] = text.trim().split(/\s+/);
  if (!parseVersion(version)) return null;
  const n = Number(stamp);
  return { version, releasedAt: Number.isFinite(n) && n > 1_000_000_000 ? new Date(n * 1000) : null };
}

/** MikroTik changelogs flag fixes as "improve security…" and list CVE ids. */
export function changelogSecurity(text: string): { security: boolean; cves: string[] } {
  const cves = [...new Set(text.match(/CVE-\d{4}-\d{4,}/gi)?.map((c) => c.toUpperCase()) ?? [])];
  return { security: cves.length > 0 || /\bsecurity\b/i.test(text), cves };
}

/**
 * Oldest version of each branch with every fix in MikroTik's security notices (mikrotik.com/supportsec,
 * read 31 December 2026: CVE-2026-67278, CVE-2026-67279, CVE-2026-84411, CVE-2026-98432).
 * NetPort's staff can replace this list without a release; it holds when they have not, or when theirs is broken.
 */
export const BUILT_IN_SAFE_VERSIONS = ['6.49.23', '7.24.6', '7.25.1'];
const MAX_SAFE_VERSIONS = 20;

/**
 * Below the safe list? A branch in the list (7.24) is compared with its own entry. Any other
 * branch is safe only when it is newer than every listed one of the same major version.
 */
export function knownExploitable(version: string | null | undefined, safe: readonly string[] = BUILT_IN_SAFE_VERSIONS): boolean {
  const v = parseVersion(version);
  if (!v) return false;
  const list = safe.map((s) => parseVersion(s)!);
  const same = list.filter((s) => s.major === v.major);
  if (!same.length) return list.every((s) => s.major > v.major);
  const branch = same.find((s) => s.minor === v.minor);
  if (branch) return compareVersions(version, branch.raw) < 0;
  return same.some((s) => s.minor > v.minor);
}

/** The list sorted, or what is wrong with it. It may add branches, but never go below the built-in list. */
export function checkSafeVersions(input: unknown): { ok: true; versions: string[] } | { ok: false; error: string } {
  if (!Array.isArray(input) || !input.length || input.length > MAX_SAFE_VERSIONS) return { ok: false, error: `Enter 1 to ${MAX_SAFE_VERSIONS} versions` };
  const branches = new Map<string, string>();
  for (const raw of input as unknown[]) {
    const v = typeof raw === 'string' && /^\d{1,3}\.\d{1,3}(\.\d{1,3})?$/.test(raw) ? parseVersion(raw) : null;
    if (!v) return { ok: false, error: `"${String(raw).slice(0, 20)}" is not a final RouterOS version such as 7.25.3` };
    const branch = `${v.major}.${v.minor}`;
    if (branches.has(branch)) return { ok: false, error: `Enter only one version for ${branch}` };
    branches.set(branch, v.raw);
  }
  const versions = [...branches.values()].sort(compareVersions);
  if (!versions.some((v) => parseVersion(v)!.major === 7)) return { ok: false, error: 'Include a RouterOS 7 version' };
  for (const min of BUILT_IN_SAFE_VERSIONS) {
    const m = parseVersion(min)!;
    const own = branches.get(`${m.major}.${m.minor}`);
    if (own && compareVersions(own, min) < 0) return { ok: false, error: `${own} has known security holes. The oldest safe version is ${min}` };
    // Without its own entry, a branch is only unsafe while a newer one is listed.
    if (!own && versions.some((v) => parseVersion(v)!.major === m.major) && !versions.some((v) => parseVersion(v)!.major === m.major && compareVersions(v, min) > 0)) {
      return { ok: false, error: `Include ${min} or newer` };
    }
  }
  return { ok: true, versions };
}

export type UpdateStatus = 'up_to_date' | 'update_available' | 'security_update' | 'unsupported' | 'unknown';

export interface ReleaseLite {
  version: string;
  security: boolean;
}

/**
 * Where a router stands on its channel. v6 and older are unsupported here (no REST API, and
 * v6 → v7 is a technician-present job). A security fix anywhere between the installed and the
 * latest release makes the whole jump a security update. A version below the safe list is never
 * called up to date, even when no newer release is known.
 */
export function updateStatus(installed: string | null | undefined, channel: ReleaseLite[], safe?: readonly string[]): { status: UpdateStatus; latest: string | null } {
  const v = parseVersion(installed);
  if (!v) return { status: 'unknown', latest: null };
  if (v.major < 7) return { status: 'unsupported', latest: null };
  const newer = channel.filter((r) => parseVersion(r.version)?.major === v.major && compareVersions(r.version, installed) > 0);
  if (!newer.length) {
    const latest = [...channel].sort((a, b) => compareVersions(b.version, a.version))[0]?.version ?? null;
    return knownExploitable(installed, safe) ? { status: 'security_update', latest: null } : { status: 'up_to_date', latest };
  }
  const latest = newer.sort((a, b) => compareVersions(b.version, a.version))[0].version;
  return { status: knownExploitable(installed, safe) || newer.some((r) => r.security) ? 'security_update' : 'update_available', latest };
}

/** Is local time (HH:MM in `tz`) inside [start, end)? Handles windows across midnight. */
export function inWindow(now: Date, tz: string, start: string, end: string): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const t = hh * 60 + mm;
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const a = toMin(start);
  const b = toMin(end);
  return a === b ? true : a < b ? t >= a && t < b : t >= a || t < b;
}
