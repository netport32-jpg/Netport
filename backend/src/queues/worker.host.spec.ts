const createRedis = jest.fn(() => ({ quit: jest.fn().mockResolvedValue('OK') }));
jest.mock('../infra/redis', () => ({ createRedis, closeRedis: jest.fn(), getRedis: () => null }));
const queues: { close: jest.Mock; upsertJobScheduler: jest.Mock }[] = [];
const workers: unknown[] = [];
jest.mock('bullmq', () => ({
  Worker: jest.fn().mockImplementation((_name: string, _fn: unknown, opts: { connection: unknown }) => {
    workers.push(opts.connection);
    return { on: jest.fn(), close: jest.fn() };
  }),
  Queue: jest.fn().mockImplementation(() => {
    const q = { on: jest.fn(), close: jest.fn().mockResolvedValue(undefined), upsertJobScheduler: jest.fn().mockResolvedValue(undefined) };
    queues.push(q);
    return q;
  }),
}));
jest.mock('../config/env', () => ({ env: { TOKEN_HASH_SECRET: 'x'.repeat(32), DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), API_PUBLIC_URL: 'https://api.test' } }));

import { WorkerHost } from './worker.host';

describe('WorkerHost Redis connections', () => {
  it('opens one shared connection and keeps no scheduler queues open', async () => {
    const host = Object.create(WorkerHost.prototype) as WorkerHost;
    Object.assign(host, { logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() }, workers: [] });
    await host.start();
    expect(createRedis).toHaveBeenCalledTimes(1);
    expect(new Set(workers).size).toBe(1);
    // One queue per queue name (not per schedule), each closed after saving its schedules.
    expect(queues.length).toBeLessThanOrEqual(5);
    for (const q of queues) expect(q.close).toHaveBeenCalled();
    expect(queues.reduce((n, q) => n + q.upsertJobScheduler.mock.calls.length, 0)).toBeGreaterThan(10);
  });
});
