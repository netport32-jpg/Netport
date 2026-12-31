import { FakeRedis } from './fixtures/fake-redis';

let redis: FakeRedis | null = null;
jest.mock('../src/infra/redis', () => ({ ...jest.requireActual<object>('../src/infra/redis'), getRedis: () => redis }));

import { DatabaseService } from '../src/database/database.service';
import { createTestContext, type TestContext } from './helpers';

jest.setTimeout(120_000);

/** What an outside monitor sees. Render keeps using /health, which must not depend on anything. */
describe('GET /ready (e2e)', () => {
  let ctx: TestContext;
  let minutes = 0;
  /** A minute after the last answer, which is reused for a moment. */
  const later = async () => {
    minutes++;
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + minutes * 60_000);
    await redis!.set('netport:worker:beat', Date.now());
    const res = await ctx.http().get('/ready');
    jest.mocked(Date.now).mockRestore();
    return res;
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    redis = new FakeRedis();
  });
  afterAll(async () => {
    redis = null;
    await ctx?.close();
  });

  it('says the worker is down when it has not reported, and recovers', async () => {
    const down = await ctx.http().get('/ready');
    expect([down.status, down.body]).toEqual([503, { status: 'not_ready', checks: { database: 'ok', redis: 'ok', worker: 'fail' } }]);
    expect((await later()).body).toEqual({ status: 'ready', checks: { database: 'ok', redis: 'ok', worker: 'ok' } });
  });

  it('fails quickly and without details when the database hangs; /health does not change', async () => {
    const db = jest.spyOn(ctx.app.get(DatabaseService), 'ping').mockImplementation(() => new Promise(() => undefined));
    const started = performance.now();
    const res = await later();
    expect(performance.now() - started).toBeLessThan(3_500);
    expect([res.status, res.body.checks.database]).toEqual([503, 'fail']);
    expect(Object.keys(res.body)).toEqual(['status', 'checks']);
    const health = await ctx.http().get('/health').expect(200);
    expect(health.body).toEqual({ status: 'ok', uptimeSeconds: expect.any(Number) });
    db.mockRestore();
  });

  it('many checks at once ask the database once', async () => {
    const ping = jest.spyOn(ctx.app.get(DatabaseService), 'ping');
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000);
    await Promise.all(Array.from({ length: 20 }, () => ctx.http().get('/ready')));
    jest.mocked(Date.now).mockRestore();
    expect(ping).toHaveBeenCalledTimes(1);
  });
});
