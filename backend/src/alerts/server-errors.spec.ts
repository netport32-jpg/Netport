import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { FakeRedis } from '../../test/fixtures/fake-redis';

let redis: FakeRedis | null = null;
jest.mock('../infra/redis', () => ({ getRedis: () => redis }));

import { countResponses, errorRate, takeWindow } from './server-errors';

const MINUTE = 60_000;

describe('server errors', () => {
  const answer = (n: number, status: number, path = '/customers') => {
    for (let i = 0; i < n; i++) {
      const res = Object.assign(new EventEmitter(), { statusCode: status });
      countResponses({ path } as Request, res as unknown as Response, () => undefined);
      res.emit('finish');
    }
  };
  beforeEach(async () => {
    redis = null;
    await takeWindow(0);
  });

  it('is urgent above 1 in 100, and good again below it', async () => {
    answer(1000, 200);
    answer(11, 500);
    expect(errorRate(await takeWindow(MINUTE))).toBe('bad');
    answer(1100, 200);
    answer(11, 500);
    expect(errorRate(await takeWindow(2 * MINUTE))).toBe('good');
  });

  it('a few errors at a quiet hour are not a fault, a refused request is no error, and silence proves nothing', async () => {
    answer(9, 500);
    answer(50, 403);
    answer(50, 503, '/ready');
    expect(await takeWindow(MINUTE)).toEqual({ total: 59, failed: 9 });
    expect(errorRate({ total: 59, failed: 9 })).toBe('good');
    expect(errorRate({ total: 0, failed: 0 })).toBe('unknown');
  });

  it('adds up all servers, but not one that is gone', async () => {
    redis = new FakeRedis();
    const now = 100 * MINUTE;
    await redis.hset('netport:http:window', 'other', JSON.stringify({ at: now - 3 * MINUTE, total: 100, failed: 8 }));
    await redis.hset('netport:http:window', 'gone', JSON.stringify({ at: now - 20 * MINUTE, total: 100, failed: 90 }));
    answer(4, 500);
    expect(await takeWindow(now)).toEqual({ total: 104, failed: 12 });
    expect(Object.keys(await redis.hgetall('netport:http:window'))).not.toContain('gone');
    redis.down = true;
    answer(2, 500);
    expect(await takeWindow(now)).toEqual({ total: 2, failed: 2 });
  });
});
