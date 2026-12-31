import { WorkerHost } from './worker.host';

/** A job BullMQ will not try again is a loss somebody must hear of; an earlier try is not. */
describe('WorkerHost: a job that finally fails', () => {
  const notify = jest.fn().mockResolvedValue(undefined);
  const burst = jest.fn().mockResolvedValue(0);
  const host = Object.assign(Object.create(WorkerHost.prototype) as object, {
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
    alerts: { notify, burst },
  }) as unknown as WorkerHost;
  const failed = (queue: string, job: object | undefined) => host.onFailed(queue as never, job as never, new Error('boom'));
  beforeEach(() => jest.clearAllMocks());

  it('is reported once it is given up, with the ISP and not the customer', async () => {
    await failed('payments', { id: '1', name: 'stk-query', attemptsMade: 2, data: { tenantId: 't1' } });
    expect(notify).not.toHaveBeenCalled();
    await failed('payments', { id: '1', name: 'stk-query', attemptsMade: 5, finishedOn: 1, data: { tenantId: 't1', phone: '254712345678' } });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'jobs.failed', key: 'jobs.failed:payments:stk-query', severity: 'critical', tenantId: 't1' }));
    expect(JSON.stringify(notify.mock.calls)).not.toContain('254712345678');
  });

  it('a job that hung until it was dropped is reported too', async () => {
    await failed('payments', undefined);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('single messages are reported only when several fail: one wrong number is no fault of NetPort', async () => {
    const sms = { id: '2', name: 'sms', attemptsMade: 5, finishedOn: 1, data: {} };
    await failed('notifications', sms);
    expect(notify).not.toHaveBeenCalled();
    burst.mockResolvedValueOnce(5);
    await failed('notifications', sms);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warning' }));
  });

  it('timed jobs run again by themselves: the watch reports them when they stay late', async () => {
    await failed('payments', { id: '3', name: 'sweep', attemptsMade: 1, finishedOn: 1, data: {} });
    expect(notify).not.toHaveBeenCalled();
  });
});
