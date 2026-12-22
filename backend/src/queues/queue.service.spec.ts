import { Job, type Queue } from 'bullmq';
import { BullQueueService, QUEUES } from './queue.service';

/** Tests use the in-memory queue, which accepts any id. BullMQ does not, and the message is lost. */
describe('BullQueueService job ids', () => {
  const fake = { toKey: (k: string) => k, opts: { prefix: 'x' }, keys: {}, qualifiedName: 'q' };
  const bullAccepts = (jobId: string) => {
    const job = new Job(fake as never, 'sms', {}, { jobId });
    (job as unknown as { validateOptions(j: unknown): void }).validateOptions({});
  };

  it('BullMQ still refuses our four-part ids as they are', () => {
    expect(() => bullAccepts('incsms:1:down:2')).toThrow('Custom Id cannot contain');
  });

  it('changes ids so outage SMS, on-call alerts and limit emails are queued', async () => {
    const service = new BullQueueService();
    const used: string[] = [];
    const queue = { add: (_n: string, _d: unknown, o: { jobId: string }) => Promise.resolve(used.push(o.jobId)) };
    jest.spyOn(service as unknown as { queue: () => Queue }, 'queue').mockReturnValue(queue as unknown as Queue);
    for (const jobId of ['incsms:1:down:2', 'page:1:start:2', 'limit-near:1:customers:2026-12', 'bcsms:1:2']) {
      await service.add(QUEUES.notifications, 'sms', {}, { jobId });
    }
    expect(used).toEqual(['incsms-1-down-2', 'page-1-start-2', 'limit-near-1-customers-2026-12', 'bcsms-1-2']);
    for (const id of used) expect(() => bullAccepts(id)).not.toThrow();
  });
});
