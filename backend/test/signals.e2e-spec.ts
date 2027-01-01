import type { AlertPayload, AlertsService } from '../src/alerts/alerts.service';
import { SignalsService } from '../src/alerts/signals.service';
import { env } from '../src/config/env';
import { DatabaseService } from '../src/database/database.service';
import { MpesaCallbacksService } from '../src/payments/mpesa/callbacks.service';
import { createTestContext, setupTenant, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Faults that only the data shows: each one is told, stays quiet when all is normal, and ends. */
describe('Signals (e2e)', () => {
  let ctx: TestContext;
  let isp: TenantFixture;
  let open: Set<string>;
  let watch: SignalsService;
  const notify = jest.fn((p: AlertPayload) => Promise.resolve(void open.add(p.key ?? p.kind)));
  const resolve = jest.fn((key: string) => Promise.resolve(void open.delete(key)));

  const sql = (text: string, values: unknown[] = []) => ctx.admin.query(text, values);
  const ago = (minutes: number, from = Date.now()) => new Date(from - minutes * MINUTE);
  const last = () => notify.mock.calls.at(-1)?.[0];
  const rounds = async (n = 1, now = Date.now()) => {
    for (let i = 0; i < n; i++) await watch.round(now);
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    isp = await setupTenant(ctx);
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    open = new Set();
    watch = new SignalsService(ctx.app.get(DatabaseService), { notify, resolve, open: () => Promise.resolve(open) } as unknown as AlertsService);
    // Files of one run share a database: other tests left rows here that point at these.
    await sql('truncate mpesa_callbacks, invoices, payments, message_delivery_logs, assistant_conversations, router_hubs, nas_devices cascade');
  });
  afterEach(() => (env.DATABASE_STORAGE_GB = undefined));
  afterAll(() => ctx?.close());

  it('is quiet on a normal day, and only reads', async () => {
    env.DATABASE_STORAGE_GB = 100;
    await rounds(3);
    expect(notify).not.toHaveBeenCalled();
    await expect(watch.read((q) => q.execute('delete from payments where false'))).rejects.toThrow();
  });

  describe('payment messages that wait', () => {
    const message = (minutes: number, o: { result?: string; attempts?: number; kind?: string; payload?: object } = {}) =>
      sql(
        `insert into mpesa_callbacks (tenant_id, account_id, kind, payload, result, attempts, created_at)
         select $1, id, $2, $3, $4, $5, $6 from tenant_collection_accounts where tenant_id = $1 limit 1 returning id`,
        [isp.tenantId, o.kind ?? 'c2b_confirmation', o.payload ?? {}, o.result ?? 'error', o.attempts ?? 2, ago(minutes)],
      );

    it('warns after 5 minutes, is urgent after 10, and ends when they are processed', async () => {
      await message(3);
      await message(60, { result: 'accepted' });
      await message(60, { kind: 'c2b_validation' });
      await rounds();
      expect(notify).not.toHaveBeenCalled();
      await message(6);
      await rounds();
      expect(last()).toMatchObject({ kind: 'payments.waiting', severity: 'warning', ends: 'resolve' });
      await message(11);
      await rounds();
      expect(last()).toMatchObject({ kind: 'payments.waiting', severity: 'critical', title: expect.stringContaining('2 ') });
      await sql(`update mpesa_callbacks set result = 'accepted'`);
      await rounds();
      expect(resolve).not.toHaveBeenCalled();
      await rounds();
      expect(resolve).toHaveBeenCalledWith('payments.waiting');
    });

    it('leaves a message to payments.callback_abandoned once the retry has given it up, without calling it solved', async () => {
      const { rows } = await message(60, { attempts: 11, payload: { TransID: 'QWERTY1234', TransAmount: '10', BusinessShortCode: isp.shortcode, BillRefNumber: 'X' } });
      await rounds();
      expect(last()).toMatchObject({ kind: 'payments.waiting', severity: 'critical' });
      const callbacks = ctx.app.get(MpesaCallbacksService);
      jest.spyOn(callbacks as unknown as { applyConfirmation: () => Promise<string> }, 'applyConfirmation').mockResolvedValueOnce('error');
      await callbacks.retryUnfinished();
      expect((await sql('select attempts from mpesa_callbacks where id = $1', [rows[0].id])).rows[0].attempts).toBe(12);
      notify.mockClear();
      await rounds(3);
      expect(notify).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      // Nothing was open: it is not reported a second time.
      open.clear();
      await rounds();
      expect(notify).not.toHaveBeenCalled();
    });

    it('reports a message that nothing will try again and nobody was told about', async () => {
      await message(60, { result: 'received', attempts: 12 });
      await rounds();
      expect(last()).toMatchObject({ kind: 'payments.waiting', severity: 'critical', body: expect.stringContaining('1 of them will not be tried again') });
    });
  });

  describe('an ISP without payments in its busy hour', () => {
    /** `perHalfHour` payments in each half hour before this time of day, on each of the last days. */
    const history = (tenantId: string, perHalfHour: number, days = 28) =>
      sql(
        `insert into payments (tenant_id, provider, method, status, amount, paid_at)
         select $1, 'mpesa', 'c2b', 'success', 100, $2::timestamptz - make_interval(hours => 24 * d) - make_interval(secs => 60 + i * 1800.0 / $3)
         from generate_series(1, $4::int) d, generate_series(0, $3::int * 3 - 1) i`,
        [tenantId, new Date(), perHalfHour, days],
      );
    const paid = (tenantId: string, minutes: number, method = 'c2b') =>
      sql(`insert into payments (tenant_id, provider, method, status, amount, paid_at) values ($1, 'mpesa', $2, 'success', 100, $3)`, [tenantId, method, ago(minutes)]);

    it('warns after 30 minutes, is urgent after 60, and ends with the next payment', async () => {
      await history(isp.tenantId, 12);
      await paid(isp.tenantId, 20);
      await rounds();
      expect(notify).not.toHaveBeenCalled();
      await sql(`delete from payments where paid_at > $1`, [ago(25)]);
      await paid(isp.tenantId, 40);
      // Cash that staff wrote down says nothing about M-Pesa.
      await paid(isp.tenantId, 2, 'manual');
      await rounds();
      expect(last()).toMatchObject({ kind: 'payments.quiet', key: `payments.quiet:${isp.tenantId}`, tenantId: isp.tenantId, severity: 'warning', ends: 'resolve' });
      await sql(`delete from payments where paid_at > $1`, [ago(45)]);
      await paid(isp.tenantId, 61);
      await rounds();
      expect(last()).toMatchObject({ key: `payments.quiet:${isp.tenantId}`, severity: 'critical' });
      // The busy hour passing is not a repair.
      await sql(`delete from payments where paid_at < $1`, [ago(DAY / MINUTE - 100)]);
      await rounds(3);
      expect(resolve).not.toHaveBeenCalled();
      await paid(isp.tenantId, 1);
      await rounds(2);
      expect(resolve).toHaveBeenCalledWith(`payments.quiet:${isp.tenantId}`);
    });

    it('says nothing about a small, a new, or a suspended ISP, or one with quiet days', async () => {
      const [small, fresh, stopped, uneven] = await Promise.all([1, 2, 3, 4].map(() => setupTenant(ctx)));
      await history(small.tenantId, 4);
      await history(fresh.tenantId, 20, 20);
      await history(stopped.tenantId, 20);
      await sql(`update tenants set status = 'suspended' where id = $1`, [stopped.tenantId]);
      await history(uneven.tenantId, 20);
      await sql(`delete from payments where tenant_id = $1 and paid_at < $2 and paid_at > $3`, [uneven.tenantId, ago(0, Date.now() - 3.5 * DAY), ago(0, Date.now() - 7.5 * DAY)]);
      await rounds();
      expect(notify).not.toHaveBeenCalled();
    });

    it('many quiet ISPs are one alert', async () => {
      const many = await Promise.all([1, 2, 3, 4].map(() => setupTenant(ctx)));
      for (const t of many) await history(t.tenantId, 12);
      await rounds();
      expect(notify).toHaveBeenCalledTimes(1);
      expect(last()).toMatchObject({ kind: 'payments.quiet', severity: 'critical', title: expect.stringContaining('4 ISPs') });
      expect(last()!.key).toBeUndefined();
    });
  });

  describe('messages that fail', () => {
    const messages = (channel: string, status: string, n: number, key: string | null = null) =>
      sql(
        `insert into message_delivery_logs (tenant_id, channel, to_masked, status, message_key, created_at)
         select $1, $2, '2547****' || i, $3, $4 || i, $5 from generate_series(1, $6::int) i`,
        [isp.tenantId, channel, status, key, ago(5), n],
      );

    it.each(['sms', 'email'])('%s: warns at 10 in 100, is urgent at 50 in 100, and ends when messages arrive again', async (channel) => {
      await messages(channel, 'failed', 9, 'few');
      await rounds();
      expect(notify).not.toHaveBeenCalled();
      await messages(channel, 'failed', 3, 'more');
      await messages(channel, 'sent', 88, 'good');
      await rounds();
      expect(last()).toMatchObject({ kind: 'messages.failing', key: `messages.failing:${channel}`, severity: 'warning' });
      await sql(`delete from message_delivery_logs where message_key like 'good%'`);
      await rounds();
      expect(last()).toMatchObject({ key: `messages.failing:${channel}`, severity: 'critical' });
      // Nothing sent at all proves nothing.
      await sql('delete from message_delivery_logs');
      await rounds(3);
      expect(resolve).not.toHaveBeenCalled();
      await messages(channel, 'sent', 3, 'back');
      await rounds(2);
      expect(resolve).toHaveBeenCalledWith(`messages.failing:${channel}`);
    });

    it('a message that arrived by another route did not fail, and one tried five times failed once', async () => {
      await messages('sms', 'failed', 15, 'a');
      await messages('sms', 'sent', 15, 'a');
      for (let i = 0; i < 5; i++) await messages('email', 'failed', 3);
      await rounds();
      expect(notify).not.toHaveBeenCalled();
    });

    it('counts WhatsApp replies', async () => {
      const { rows } = await sql(`insert into assistant_conversations (tenant_id, channel, status) values ($1, 'whatsapp', 'human') returning id`, [isp.tenantId]);
      const replies = (from: number, to: number, status: string) =>
        sql(
          `insert into assistant_messages (tenant_id, conversation_id, seq, author, body, delivery_status, created_at)
           select $1, $2, i, 'agent', 'x', $3, $4 from generate_series($5::int, $6::int) i`,
          [isp.tenantId, rows[0].id, status, ago(5), from, to],
        );
      await replies(1, 12, 'failed');
      await rounds();
      expect(last()).toMatchObject({ key: 'messages.failing:whatsapp', severity: 'critical' });
      await sql('delete from assistant_messages');
      await replies(1, 5, 'read');
      await rounds(2);
      expect(resolve).toHaveBeenCalledWith('messages.failing:whatsapp');
    });
  });

  describe('routers that go silent together', () => {
    const keyOf = (i: number) => `key-${i}`;
    const report = (hub: string, handshakes: (number | null)[], reported = 1) =>
      sql(`insert into router_hubs (name, reported_at, report) values ($1, $2, $3) on conflict (name) do update set reported_at = excluded.reported_at, report = excluded.report`, [
        hub,
        ago(reported),
        JSON.stringify(handshakes.map((m, i) => ({ publicKey: keyOf(i), tunnelIp: null, handshakeAt: m === null ? null : ago(m).toISOString() }))),
      ]);
    const fill = <T>(n: number, value: T) => Array.from({ length: n }, () => value);

    it('one hub: one alert that names it, also when it forgot them in a restart, and an end', async () => {
      await report('one', fill(8, 2));
      await report('two', fill(8, 2));
      await rounds(2);
      expect(notify).not.toHaveBeenCalled();
      // A restarted hub knows no earlier connections.
      const later = Date.now() + 20 * MINUTE;
      await report('one', fill(8, null), -19);
      await report('two', fill(8, -18), -19);
      await rounds(1, later);
      expect(notify).not.toHaveBeenCalled();
      await rounds(1, later);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(last()).toMatchObject({ kind: 'routers.silent', key: 'routers.silent:one', severity: 'critical', ends: 'resolve' });
      await report('one', fill(8, -18), -19);
      await rounds(2, later);
      expect(resolve).toHaveBeenCalledWith('routers.silent:one');
    });

    it('a few silent routers, or ones that never connected, are the ISP’s matter', async () => {
      await report('one', [...fill(10, 2), 60, 60, null, null, null, null]);
      await rounds(3);
      expect(notify).not.toHaveBeenCalled();
    });

    it('a quarter of all routers without a check-in is one alert, and it ends', async () => {
      const routers = (n: number, minutes: number) =>
        sql(
          `insert into nas_devices (tenant_id, name, host, api_username, api_password_enc, onboarding, last_heartbeat_at)
           select $1, 'r' || i, 'h', 'u', 'p', 'adopted', $2 from generate_series(1, $3::int) i`,
          [isp.tenantId, ago(minutes), n],
        );
      await routers(10, 1);
      await routers(3, 20);
      // Gone for weeks: not news.
      await routers(20, 20 * 24 * 60);
      await rounds(3);
      expect(notify).not.toHaveBeenCalled();
      await routers(2, 20);
      await report('one', fill(8, 60));
      await rounds(2);
      expect(new Set(notify.mock.calls.map(([p]) => p.key ?? p.kind))).toEqual(new Set(['routers.silent']));
      expect(last()).toMatchObject({ severity: 'critical', title: expect.stringContaining('5 of 15') });
      await sql('update nas_devices set last_heartbeat_at = now()');
      await report('one', fill(8, 2));
      await rounds(2);
      expect(resolve).toHaveBeenCalledWith('routers.silent');
    });
  });

  it('database storage: off without the plan size; warns at 70%, urgent at 85%, and ends', async () => {
    const { rows } = await sql('select pg_database_size(current_database())::float8 / 1e9 as gb');
    const gb = rows[0].gb as number;
    await rounds();
    expect(notify).not.toHaveBeenCalled();
    env.DATABASE_STORAGE_GB = gb / 0.75;
    await rounds();
    expect(last()).toMatchObject({ kind: 'database.storage', severity: 'warning', ends: 'resolve' });
    env.DATABASE_STORAGE_GB = gb / 0.9;
    await rounds();
    expect(last()).toMatchObject({ kind: 'database.storage', severity: 'critical' });
    env.DATABASE_STORAGE_GB = gb * 10;
    await rounds(2);
    expect(resolve).toHaveBeenCalledWith('database.storage');
  });

  it('database connections: warns at 70%, urgent at 85%, and ends', async () => {
    const inner = watch as unknown as { rows: (q: unknown) => Promise<unknown[]> };
    const real = inner.rows.bind(watch);
    let share = 0.75;
    const spy = jest.spyOn(inner, 'rows').mockImplementation(async (q) => {
      const rows = await real(q);
      // The real question answers with a small share here; only its size is replaced.
      if (!JSON.stringify(q).includes('numbackends')) return rows;
      expect((rows[0] as { share: number }).share).toBeGreaterThan(0);
      return [{ share }];
    });
    await rounds();
    expect(last()).toMatchObject({ kind: 'database.connections', severity: 'warning', ends: 'resolve' });
    share = 0.9;
    await rounds();
    expect(last()).toMatchObject({ kind: 'database.connections', severity: 'critical' });
    share = 0.3;
    await rounds(2);
    expect(resolve).toHaveBeenCalledWith('database.connections');
    spy.mockRestore();
  });

  it('a slow query is stopped, and a check that cannot run is reported', async () => {
    await expect(watch.read((q) => q.execute('select pg_sleep(20)'))).rejects.toThrow();
    jest.spyOn(watch, 'read').mockRejectedValue(new Error('canceling statement due to statement timeout'));
    open.add('payments.waiting');
    await rounds(2);
    expect(notify).not.toHaveBeenCalled();
    await rounds();
    expect(last()).toMatchObject({ kind: 'watch.blind', severity: 'warning' });
    expect(resolve).not.toHaveBeenCalledWith('payments.waiting');
    jest.restoreAllMocks();
    await rounds(2);
    expect(resolve).toHaveBeenCalledWith('watch.blind');
  });
});
