import type { Request } from 'express';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { signAccessToken } from '../../auth/tokens';
import { trackerFor } from './client-throttle';
import { ResilientThrottlerStorage } from './resilient-storage';

const req = (o: Partial<Request>) =>
  ({
    ip: '41.90.1.1',
    headers: {},
    body: {},
    query: {},
    cookies: {},
    ...o,
  }) as unknown as Request;

describe('Rate limit identity (many customers behind one address)', () => {
  it("counts sign-ins per account, so neighbours do not use up each other's tries", () => {
    const a = trackerFor(req({ body: { identifier: '0712000001' } }), true);
    const b = trackerFor(req({ body: { identifier: '0712000002' } }), true);
    expect(a).not.toBe(b);
    expect(
      trackerFor(req({ body: { identifier: ' 0712000001 ' } }), true),
    ).toBe(a);
    expect(a).not.toContain('0712000001');
  });

  it('counts signed-in calls per person and ignores a forged token', () => {
    const token = signAccessToken({
      sub: 'u1',
      typ: 'subscriber',
      sid: 's1',
      tid: 't1',
    });
    const signed =
      typeof token === 'string' ? token : (token as { token: string }).token;
    expect(
      trackerFor(
        req({ headers: { authorization: `Bearer ${signed}` } }),
        false,
      ),
    ).toBe('p:u1');
    expect(
      trackerFor(req({ headers: { authorization: 'Bearer forged' } }), false),
    ).toBe('ip:41.90.1.1');
  });

  it('keeps counting in memory while Redis is away', async () => {
    let calls = 0;
    const dead: ThrottlerStorage = {
      increment: () => {
        calls++;
        return new Promise(() => undefined);
      },
    };
    const storage = new ResilientThrottlerStorage(dead);
    const hit = () => storage.increment('k', 60_000, 2, 60_000, 'default');
    await hit();
    await hit();
    expect((await hit()).isBlocked).toBe(true);
    expect(calls).toBe(1);
  });
});
