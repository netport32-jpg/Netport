import { FakeRedis } from '../../test/fixtures/fake-redis';

let redis: FakeRedis;
jest.mock('../infra/redis', () => ({ getRedis: () => redis }));

import type { DatabaseService } from '../database/database.service';
import type { HubClient } from '../network/hub.client';
import { SCHEDULES } from '../queues/worker.host';
import type { AlertPayload, AlertsService } from './alerts.service';
import { lateness, WatchService } from './watch.service';

const MINUTE = 60_000;

describe('WatchService', () => {
  let now = Date.UTC(2027, 0, 5, 9);
  let open: Set<string>;
  const ping = jest.fn();
  const notify = jest.fn((p: AlertPayload) => Promise.resolve(void open.add(p.key ?? p.kind)));
  const resolve = jest.fn((key: string) => Promise.resolve(void open.delete(key)));
  const health = jest.fn();
  let watch: WatchService;

  /** Half a minute per round, the worker reporting unless told otherwise. */
  const rounds = async (n: number, worker = true) => {
    for (let i = 0; i < n; i++) {
      now += 30_000;
      if (worker && !redis.down) await redis.set('netport:worker:beat', now);
      await watch.tick();
    }
  };
  const allJobsRan = () => Promise.all(SCHEDULES.map((s) => redis.hset('netport:jobs:done', `${s.queue}:${s.name}`, now)));

  beforeEach(() => {
    now += 60 * MINUTE;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    redis = new FakeRedis();
    open = new Set();
    jest.clearAllMocks();
    ping.mockResolvedValue(undefined);
    health.mockResolvedValue([]);
    watch = new WatchService({ ping } as unknown as DatabaseService, { notify, resolve, open: () => Promise.resolve(open), sweep: () => Promise.resolve() } as unknown as AlertsService, { health } as unknown as HubClient);
  });
  afterEach(() => jest.restoreAllMocks());

  it('is quiet when everything works', async () => {
    for (let i = 0; i < 30; i++) {
      await allJobsRan();
      await rounds(1);
    }
    expect(notify).not.toHaveBeenCalled();
  });

  it('notices that the worker stopped, and that it is back', async () => {
    await rounds(2);
    await rounds(12, false);
    expect(notify.mock.calls[0][0]).toMatchObject({ kind: 'service.worker', severity: 'critical', ends: 'resolve' });
    await rounds(1);
    expect(resolve).toHaveBeenCalledWith('service.worker');
  });

  it('notices a database or Redis outage, but not one missed answer', async () => {
    ping.mockRejectedValueOnce(new Error('blip'));
    await rounds(2);
    expect(notify).not.toHaveBeenCalled();
    ping.mockRejectedValue(new Error('away'));
    redis.down = true;
    await rounds(3);
    // The worker is not blamed: it reports through Redis.
    expect(new Set(notify.mock.calls.map(([p]) => p.kind))).toEqual(new Set(['service.database', 'service.redis']));
  });

  it('notices a hub that stopped, or that cannot reach NetPort, and its return', async () => {
    const one = { name: 'one', ok: true, api: true };
    const two = { name: 'two', ok: true, api: null };
    health.mockResolvedValueOnce([{ ...one, ok: false }, two]).mockResolvedValue([one, two]);
    await rounds(3);
    expect(notify).not.toHaveBeenCalled();
    health.mockResolvedValue([{ ...one, ok: false }, two]);
    await rounds(2);
    expect(notify.mock.calls.at(-1)![0]).toMatchObject({ kind: 'service.hub', key: 'service.hub:one', severity: 'warning', ends: 'resolve' });
    await rounds(2);
    expect(notify.mock.calls.at(-1)![0]).toMatchObject({ key: 'service.hub:one', severity: 'critical' });
    health.mockResolvedValue([one, { ...two, api: false }]);
    await rounds(2);
    expect(resolve).toHaveBeenCalledWith('service.hub:one');
    expect(notify.mock.calls.at(-1)![0]).toMatchObject({ key: 'service.hub:two', title: expect.stringContaining('cannot reach NetPort') });
    // Taken out of the settings: nothing is left to watch.
    health.mockResolvedValue([one]);
    await rounds(1);
    expect(resolve).toHaveBeenCalledWith('service.hub:two');
  });

  it('notices one timed job that no longer runs, with its last error, and its return', async () => {
    const sweep = 'payments:sweep';
    await allJobsRan();
    await redis.hset('netport:jobs:error', sweep, 'relation missing');
    const others = async () => {
      const last = await redis.hget('netport:jobs:done', sweep);
      await allJobsRan();
      await redis.hset('netport:jobs:done', sweep, last!);
    };
    for (let i = 0; i < 24; i++) {
      await others();
      await rounds(1);
    }
    expect(notify.mock.calls[0][0]).toMatchObject({ key: `jobs.late:${sweep}`, severity: 'warning', body: expect.stringContaining('relation missing') });
    for (let i = 0; i < 16; i++) {
      await others();
      await rounds(1);
    }
    expect(notify.mock.calls.at(-1)![0]).toMatchObject({ key: `jobs.late:${sweep}`, severity: 'critical' });
    expect(new Set(notify.mock.calls.map(([p]) => p.key))).toEqual(new Set([`jobs.late:${sweep}`]));
    await allJobsRan();
    await rounds(1);
    expect(resolve).toHaveBeenCalledWith(`jobs.late:${sweep}`);
  });

  it('many late jobs are one alert', async () => {
    await allJobsRan();
    await rounds(40);
    expect(new Set(notify.mock.calls.map(([p]) => p.key ?? p.kind)).has('jobs.late')).toBe(true);
    expect(notify.mock.calls.at(-1)![0].kind).toBe('jobs.late');
    expect(notify.mock.calls.at(-1)![0].key).toBeUndefined();
  });

  it('a daily job may start an hour late; two missed runs are urgent', () => {
    const day = 24 * 60 * MINUTE;
    expect(lateness(day, 0, day + 30 * MINUTE)).toBeNull();
    expect(lateness(day, 0, day + 90 * MINUTE)).toBe('warning');
    expect(lateness(day, 0, 2 * day + 90 * MINUTE)).toBe('critical');
    expect(lateness(5_000, 0, 6 * MINUTE)).toBe('warning');
    expect(lateness(5_000, 0, 16 * MINUTE)).toBe('critical');
  });
});
