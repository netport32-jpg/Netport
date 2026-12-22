import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import { getRedis } from '../infra/redis';

export const QUEUES = {
  payments: 'payments',
  access: 'access',
  notifications: 'notifications',
  billing: 'billing-cycle',
  /** Support assistant replies: slow model calls kept apart from SMS and payments. */
  assistant: 'assistant',
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface EnqueuedJob {
  queue: QueueName;
  name: string;
  data: Record<string, unknown>;
  opts?: JobsOptions;
}

/** Producer abstraction so services never depend on BullMQ directly (tests use the in-memory variant). */
export abstract class QueueService {
  abstract add(queue: QueueName, name: string, data: Record<string, unknown>, opts?: JobsOptions): Promise<void>;
}

export const QUEUE_PREFIX = 'netport';

/** BullMQ waits for Redis without a limit; a web request must not. */
const ENQUEUE_TIMEOUT_MS = 3_000;

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The job queue did not answer in time')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * BullMQ refuses ids with a colon (unless they have exactly three parts), and the job is lost.
 * Our ids are written as `kind:id:part:part`, so they are changed here, for every caller.
 */
export function bullJobId(id: string): string {
  return id.replace(/:/g, '-');
}

@Injectable()
export class BullQueueService extends QueueService implements OnModuleDestroy {
  private readonly logger = new Logger(BullQueueService.name);
  private readonly queues = new Map<QueueName, Queue>();

  private queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      const connection = getRedis();
      if (!connection) throw new Error('REDIS_URL is required for queues');
      q = new Queue(name, {
        connection,
        prefix: QUEUE_PREFIX,
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: { age: 7 * 24 * 3600, count: 5_000 },
          removeOnFail: { age: 30 * 24 * 3600 },
        },
      });
      // Without a listener BullMQ prints every dropped connection raw; the shared client already logs once.
      q.on('error', () => undefined);
      this.queues.set(name, q);
    }
    return q;
  }

  async add(queue: QueueName, name: string, data: Record<string, unknown>, opts?: JobsOptions): Promise<void> {
    const safe = opts?.jobId ? { ...opts, jobId: bullJobId(opts.jobId) } : opts;
    try {
      await within(this.queue(queue).add(name, data, safe), ENQUEUE_TIMEOUT_MS);
    } catch (err) {
      // A deterministic jobId that already exists is a no-op, not an error.
      this.logger.error({ err, queue, name }, 'Failed to enqueue job');
      throw err;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}

/** Records jobs instead of sending them to Redis. Used in tests. */
@Injectable()
export class InMemoryQueueService extends QueueService {
  readonly jobs: EnqueuedJob[] = [];
  add(queue: QueueName, name: string, data: Record<string, unknown>, opts?: JobsOptions): Promise<void> {
    this.jobs.push({ queue, name, data, opts });
    return Promise.resolve();
  }
  take(queue: QueueName, name?: string): EnqueuedJob[] {
    const out = this.jobs.filter((j) => j.queue === queue && (!name || j.name === name));
    for (const j of out) this.jobs.splice(this.jobs.indexOf(j), 1);
    return out;
  }
}
