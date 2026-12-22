const KEY = "np_chunk_reload";
const ONCE_PER_MS = 60_000;

/** A page file that is gone from the server: NetPort was updated while this tab was open. */
export function isChunkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /dynamically imported module|Importing a module script failed|Unable to preload|error loading dynamically/i.test(msg);
}

/** Reloads to get the new version, at most once a minute so a real outage can't cause a loop. */
export function reloadForNewVersion(now = Date.now(), reload: () => void = () => window.location.reload()): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  try {
    if (now - Number(sessionStorage.getItem(KEY) ?? 0) < ONCE_PER_MS) return false;
    sessionStorage.setItem(KEY, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}
