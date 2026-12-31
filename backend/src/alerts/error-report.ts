import { currentStore } from '../common/context';
import { env } from '../config/env';

const REPEAT_AFTER_MS = 60_000;
const TIMEOUT_MS = 3_000;
const sentAt = new Map<string, number>();

/** First line of the stack that is our own code, without the folder it runs in. */
function placeOf(err: Error): string {
  const line = (err.stack ?? '').split('\n').find((l) => /[\\/](?:src|dist|test)[\\/]/.test(l) && !l.includes('node_modules'));
  return /[\\/]((?:src|dist|test)[\\/][^()\s]+)/.exec(line ?? '')?.[1].replace(/\\/g, '/') ?? 'unknown';
}

/**
 * Off unless ERROR_REPORT_URL is set. Sends the kind of error, its place in the code, the ISP's id
 * and the request id. Never the message, the request or its address: those can hold personal data.
 * The same error from the same place is sent once a minute.
 */
export function reportError(err: unknown): void {
  if (!env.ERROR_REPORT_URL || !(err instanceof Error)) return;
  const [type, place] = [err.name, placeOf(err)];
  const now = Date.now();
  if (now - (sentAt.get(`${type}@${place}`) ?? 0) < REPEAT_AFTER_MS) return;
  if (sentAt.size > 500) sentAt.clear();
  sentAt.set(`${type}@${place}`, now);
  const store = currentStore();
  void (async () => {
    await fetch(env.ERROR_REPORT_URL!, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type, place, tenantId: store?.tenantId ?? null, requestId: store?.requestId ?? null, at: new Date(now).toISOString() }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  })().catch(() => process.stderr.write('Error report could not be sent\n'));
}
