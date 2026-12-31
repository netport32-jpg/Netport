import { FakeRedis } from '../../test/fixtures/fake-redis';

let redis: FakeRedis | null = new FakeRedis();
jest.mock('../infra/redis', () => ({ getRedis: () => redis }));

import { env } from '../config/env';
import type { MessagingService } from '../messaging/messaging.service';
import type { SmsSender } from '../messaging/senders';
import { AlertsService } from './alerts.service';

const MINUTE = 60_000;
const [FIRST, SECOND] = ['first@ops.test', 'second@ops.test'];

/** One fault, one message; the right person; an ending; and never a broken payment. */
describe('AlertsService', () => {
  let mail: jest.Mock<Promise<void>, [{ to: string; subject: string; text: string }]>;
  let sms: jest.Mock;
  let now: number;
  const service = () =>
    new AlertsService({ sendEmailNow: mail, sendSmsNow: sms } as unknown as MessagingService, { send: sms } as unknown as SmsSender);
  const to = (who: string) => mail.mock.calls.map(([m]) => m).filter((m) => m.to === who);
  const down = { kind: 'service.worker', title: 'The background worker has stopped', body: 'Open Render.', severity: 'critical', ends: 'resolve' } as const;

  beforeEach(() => {
    redis = new FakeRedis();
    mail = jest.fn().mockResolvedValue(undefined);
    sms = jest.fn().mockResolvedValue({});
    now = Date.UTC(2027, 0, 5, 9);
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    Object.assign(env, { ALERT_EMAIL_TO: [FIRST], ALERT_SMS_TO: undefined, ALERT_SECOND_EMAIL_TO: [SECOND], ALERT_SECOND_SMS_TO: undefined });
  });
  afterEach(() => jest.restoreAllMocks());

  it('tells about one fault once, also after a restart, then says it is solved', async () => {
    await service().notify(down);
    now += 40 * MINUTE;
    await service().notify(down);
    await service().notify(down);
    expect(to(FIRST)).toHaveLength(1);

    await service().resolve('service.worker');
    await service().resolve('service.worker');
    expect(to(FIRST)).toHaveLength(2);
    expect(to(FIRST)[1].subject).toContain('Solved');
    expect(to(FIRST)[1].text).not.toContain('/alerts/');

    await service().notify(down);
    expect(to(FIRST)).toHaveLength(3);
  });

  it('counts failures across a restart', async () => {
    for (let i = 0; i < env.ALERT_SECURITY_BURST_THRESHOLD - 1; i++) await service().noteSecurityEvent('security.login_failed');
    expect(mail).not.toHaveBeenCalled();
    await service().noteSecurityEvent('security.login_failed');
    expect(to(FIRST)).toHaveLength(1);
  });

  it('tells the second person when the first has not confirmed in 15 minutes', async () => {
    await service().notify(down);
    now += 14 * MINUTE;
    await service().sweep();
    expect(to(SECOND)).toHaveLength(0);
    now += 2 * MINUTE;
    await service().sweep();
    await service().sweep();
    expect(to(SECOND)).toHaveLength(1);
    await service().resolve('service.worker');
    expect(to(SECOND)[1].subject).toContain('Solved');
  });

  it('leaves the second person alone once the first confirms', async () => {
    await service().notify(down);
    const token = /\/alerts\/([0-9a-f]{32})/.exec(to(FIRST)[0].text)![1];
    expect(await service().acknowledge('0'.repeat(32))).toBe(false);
    expect(await service().acknowledge(token)).toBe(true);
    now += 60 * MINUTE;
    await service().sweep();
    expect(to(SECOND)).toHaveLength(0);
  });

  it('a warning goes to the first person only, and is sent again when it becomes urgent', async () => {
    await service().notify({ ...down, severity: 'warning' });
    now += 60 * MINUTE;
    await service().notify({ ...down, severity: 'warning' });
    await service().sweep();
    expect(mail).toHaveBeenCalledTimes(1);
    await service().notify(down);
    expect(to(FIRST)).toHaveLength(2);
    await service().sweep();
    expect(to(SECOND)).toHaveLength(0);
    now += 16 * MINUTE;
    await service().sweep();
    expect(to(SECOND)).toHaveLength(1);
  });

  it('a fault without a clear end is closed when it has been quiet', async () => {
    const spike = { kind: 'stk.failures', title: 'Many failed prompts', body: 'x' };
    await service().notify(spike);
    now += 50 * MINUTE;
    await service().notify(spike);
    now += 50 * MINUTE;
    await service().sweep();
    expect(mail).toHaveBeenCalledTimes(1);
    now += 20 * MINUTE;
    await service().sweep();
    expect(to(FIRST)[1].subject).toContain('No longer happening');
  });

  it('reports each lost payment, and never calls it solved', async () => {
    const lost = { kind: 'payments.callback_abandoned', title: 'Lost', body: 'x', severity: 'critical', everyTime: true } as const;
    await service().notify(lost);
    await service().notify(lost);
    expect(to(FIRST)).toHaveLength(2);
    now += 16 * MINUTE;
    await service().sweep();
    expect(to(SECOND)).toHaveLength(2);
    now += 48 * 60 * MINUTE;
    await service().sweep();
    expect(mail).toHaveBeenCalledTimes(4);
  });

  it('sends no phone number, M-Pesa code, key or password', async () => {
    await service().notify({
      kind: 'jobs.failed',
      title: 'Failed for +254 712 345 678',
      body: 'Failed query: update x\nparams: Jane Wanjiru,0712345678',
      metadata: { code: 'TLV8H2K9QX', auth: 'Bearer abcdefghijklmnopqrstuvwxyz123456', url: 'postgres://u:pw@db.test/x' },
    });
    const { subject, text } = to(FIRST)[0];
    expect(subject + text).not.toMatch(/712|Jane|TLV8H2K9QX|abcdefghijkl|u:pw/);
  });

  it('never throws, says so in the log, and tries again when the mail server is down', async () => {
    mail.mockRejectedValue(new Error('SMTP down'));
    const s = service();
    const logged = jest.spyOn((s as unknown as { logger: { error: () => void } }).logger, 'error').mockImplementation(() => undefined);
    await expect(s.notify(down)).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
    mail.mockResolvedValue(undefined);
    mail.mockClear();
    now += 6 * MINUTE;
    await s.sweep();
    expect(to(FIRST)).toHaveLength(1);
  });

  it('works without Redis: still sent once, and still solved', async () => {
    redis!.down = true;
    const s = service();
    const logged = jest.spyOn((s as unknown as { state: { logger: { warn: () => void } } }).state.logger, 'warn').mockImplementation(() => undefined);
    await s.notify(down);
    await s.notify(down);
    await s.noteStkFailure('timeout');
    expect(to(FIRST)).toHaveLength(1);
    expect(logged).toHaveBeenCalled();
    redis!.down = false;
    await s.resolve('service.worker');
    expect(to(FIRST)).toHaveLength(2);
  });

  it('sends the SMS straight to the provider when the normal route needs a database that is down', async () => {
    Object.assign(env, { ALERT_SMS_TO: '254700000001' });
    const direct = jest.fn().mockResolvedValue({});
    const s = new AlertsService(
      { sendEmailNow: mail, sendSmsNow: jest.fn().mockRejectedValue(new Error('database away')) } as unknown as MessagingService,
      { send: direct } as unknown as SmsSender,
    );
    await s.notify(down);
    expect(direct).toHaveBeenCalledWith(expect.objectContaining({ to: '254700000001' }));
  });
});
