jest.mock('../../config/env', () => ({ env: { DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), PLATFORM_SMS_FALLBACK_COST_KES: 0.8 } }));
import { PlatformSmsService } from './platform-sms.service';

const row = (id: string, provider: string, priority: number, cost: number, extra: Record<string, unknown> = {}) => ({
  id, provider, name: provider, priority, enabled: true, costKesPerSegment: cost, senderId: null, config: {}, secretsEnc: null, secretsHint: null,
  consecutiveFailures: 0, cooldownUntil: null, lastOkAt: new Date(), lastError: null, lastErrorAt: null, createdAt: new Date(), updatedAt: new Date(), ...extra,
});

function setup(rows: ReturnType<typeof row>[], results: Record<string, boolean>, fallbackOk = true) {
  const db = { asSystem: jest.fn(async (fn: (tx: unknown) => unknown) => fn(chain())) };
  function chain(): unknown {
    const c: Record<string, unknown> = {};
    for (const k of ['select', 'from', 'where', 'update', 'set']) c[k] = () => c;
    c.orderBy = () => Promise.resolve(rows);
    c.then = (res: (v: unknown) => unknown) => Promise.resolve(undefined).then(res);
    return c;
  }
  const client = { send: jest.fn(async (spec: { url: string }) => {
    const key = Object.keys(results).find((k) => spec.url.includes(k))!;
    return { ok: results[key], providerMessageId: results[key] ? `id-${key}` : null, reason: results[key] ? null : 'HTTP 500', latencyMs: 5, ambiguous: false, httpStatus: 200, snippet: null };
  }) };
  const fallback = { name: 'africastalking', send: jest.fn(async () => { if (!fallbackOk) throw new Error('down'); return { providerMessageId: 'at-1' }; }) };
  const svc = new PlatformSmsService(db as never, client as never, fallback);
  return { svc, client, fallback };
}

describe('PlatformSmsService failover', () => {
  const msg = { to: '254712345678', message: 'Hi', senderId: null, ref: 'k1' };

  it('uses the first provider and records what it cost us', async () => {
    const { svc, fallback } = setup([row('a', 'texin', 1, 0.25), row('b', 'talksasa', 2, 0.3)], { texin: true, talksasa: true });
    const attempts: unknown[] = [];
    const won = await svc.send(msg, async (a) => { attempts.push(a); });
    expect(won).toMatchObject({ ok: true, provider: 'texin', costKes: 0.25 });
    expect(attempts).toHaveLength(1);
    expect(fallback.send).not.toHaveBeenCalled();
  });

  it('fails over to the next provider, then to Africa\'s Talking last', async () => {
    const { svc } = setup([row('a', 'texin', 1, 0.25), row('b', 'talksasa', 2, 0.3)], { texin: false, talksasa: false });
    const attempts: { provider: string; ok: boolean }[] = [];
    const won = await svc.send(msg, async (a) => { attempts.push(a); });
    expect(attempts.map((a) => [a.provider, a.ok])).toEqual([['texin', false], ['talksasa', false], ['africastalking', true]]);
    expect(won).toMatchObject({ provider: 'africastalking', costKes: 0.8 });
  });

  it('tries a resting provider only after the healthy ones', async () => {
    const resting = row('a', 'texin', 1, 0.25, { cooldownUntil: new Date(Date.now() + 60_000), consecutiveFailures: 3 });
    const { svc } = setup([resting, row('b', 'talksasa', 2, 0.3)], { texin: true, talksasa: true });
    const won = await svc.send(msg, async () => undefined);
    expect(won?.provider).toBe('talksasa');
  });

  it('stops when a provider does not answer, because it may have sent the SMS; a code goes on', async () => {
    const silent = { ok: false, providerMessageId: null, reason: 'Timed out waiting for the provider', latencyMs: 10_000, ambiguous: true, httpStatus: null, snippet: null };
    const rows = () => [row('a', 'texin', 1, 0.25), row('b', 'talksasa', 2, 0.3)];
    const notice = setup(rows(), { texin: false, talksasa: true });
    notice.client.send.mockResolvedValueOnce(silent as never);
    expect(await notice.svc.send(msg, async () => undefined)).toMatchObject({ ok: false, ambiguous: true, provider: 'texin' });
    expect(notice.client.send).toHaveBeenCalledTimes(1);

    const code = setup(rows(), { texin: false, talksasa: true });
    code.client.send.mockResolvedValueOnce(silent as never);
    expect(await code.svc.send({ ...msg, evenIfUnsure: true }, async () => undefined)).toMatchObject({ ok: true, provider: 'talksasa' });
  });

  it('tells a timeout at the last provider from a refusal', async () => {
    const { svc, fallback } = setup([], {});
    fallback.send.mockRejectedValueOnce(Object.assign(new Error('timeout of 15000ms exceeded'), { isAxiosError: true, request: {}, code: 'ECONNABORTED' }));
    expect(await svc.send(msg, async () => undefined)).toMatchObject({ ok: false, ambiguous: true });
    for (const refused of [new Error('SMS rejected: InvalidPhoneNumber'), Object.assign(new Error('x'), { isAxiosError: true, request: {}, code: 'ECONNREFUSED' }), Object.assign(new Error('x'), { isAxiosError: true, request: {}, response: { status: 401 } })]) {
      fallback.send.mockRejectedValueOnce(refused);
      expect(await svc.send(msg, async () => undefined)).toBeNull();
    }
  });

  it('returns null when every provider fails', async () => {
    const { svc } = setup([row('a', 'texin', 1, 0.25)], { texin: false }, false);
    expect(await svc.send(msg, async () => undefined)).toBeNull();
  });
});
