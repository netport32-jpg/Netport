import { TaxDays } from '../tax/tax-days.service';
import { TaxPractice } from '../tax/tax-practice.service';
import { TaxSender } from '../tax/tax-sender.service';
import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { AlertsService } from '../alerts/alerts.service';
import { scrubText } from '../common/scrub';
import { CorrelatorService } from '../incidents/correlator.service';
import { CORRELATE_EVERY_MS } from '../incidents/incident-rules';
import { MfaService } from '../auth/mfa/mfa.service';
import { Queue, Worker, type Job } from 'bullmq';
import { closeRedis, createRedis } from '../infra/redis';
import { runWithStore } from '../common/context';
import { beat, BEAT_EVERY_MS, jobDone, jobError, watchJob } from './pulse';
import { QUEUE_PREFIX, QUEUES, type QueueName } from './queue.service';
import { PaymentsProcessor } from '../payments/payments.processor';
import { AccessProcessor } from '../network/access.processor';
import { RouterOnboardingService } from '../network/router-onboarding.service';
import { DiscoveryService } from '../network/takeover/discovery.service';
import { ReconcilerService } from '../network/reconciler.service';
import { PortalService } from '../hotspot/portal.service';
import { AccessVouchersService } from '../resale/access-vouchers.service';
import { BillingCycleProcessor } from '../billing/billing-cycle.processor';
import { MessagingService } from '../messaging/messaging.service';
import { BulkChangesService } from '../customers/bulk/bulk.service';
import { CompensationService } from '../compensation/compensation.service';
import { RouterOsReleasesService } from '../network/updates/releases.service';
import { RouterUpdatesService } from '../network/updates/router-updates.service';
import { UsageService } from '../usage/usage.service';
import { AssistantService } from '../assistant/assistant.service';
import { PlatformPaymentsService } from '../platform/platform-payments.service';
import { RetentionService } from '../platform/retention.service';
import { RecycleService } from '../workspace/recycle.service';
import { SaasOpsService } from '../platform/saas-ops.service';
import { SmsStockService } from '../platform/sms-stock.service';
import { DeliveryResultsService } from '../messaging/gateways/delivery-results.service';
import { WalletWarningsService } from '../messaging/wallet-warnings.service';
import { WhatsNewService } from '../whats-new/whats-new.service';
import { WebhookSender } from '../developer/webhook-sender.service';
import { ConnectionPaymentsService } from '../connections/connection-payments.service';
import { MovesService } from '../connections/moves.service';
import { ConnectionsService } from '../connections/connections.service';
import { ReferralRewardsService } from '../marketing/referral-rewards.service';
import { PushService } from '../notifications/push.service';

type Handler = (job: Job) => Promise<unknown>;

/** Repeatable jobs (cron-like). Job ids are fixed so restarts don't duplicate schedules. */
export const SCHEDULES: { queue: QueueName; name: string; everyMs: number }[] = [
  { queue: QUEUES.payments, name: 'sweep', everyMs: 5 * 60_000 },
  { queue: QUEUES.payments, name: 'platform-recheck', everyMs: 2 * 60_000 },
  { queue: QUEUES.payments, name: 'connections-sweep', everyMs: 5 * 60_000 },
  { queue: QUEUES.access, name: 'drain', everyMs: 2 * 60_000 },
  { queue: QUEUES.access, name: 'prune-heartbeats', everyMs: 24 * 60 * 60_000 },
  { queue: QUEUES.access, name: 'purge-discoveries', everyMs: 6 * 60 * 60_000 },
  { queue: QUEUES.access, name: 'reconcile', everyMs: 30 * 60_000 },
  { queue: QUEUES.access, name: 'check-paid-access', everyMs: 5 * 60_000 },
  { queue: QUEUES.access, name: 'purge-portal-sessions', everyMs: 6 * 60 * 60_000 },
  { queue: QUEUES.access, name: 'purge-auth-challenges', everyMs: 6 * 60 * 60_000 },
  { queue: QUEUES.access, name: 'sweep-vouchers', everyMs: 60 * 60_000 },
  { queue: QUEUES.access, name: 'correlate-incidents', everyMs: CORRELATE_EVERY_MS },
  { queue: QUEUES.access, name: 'router-updates', everyMs: 60_000 },
  { queue: QUEUES.access, name: 'routeros-releases', everyMs: 6 * 60 * 60_000 },
  { queue: QUEUES.access, name: 'usage-rollup', everyMs: 24 * 60 * 60_000 },
  { queue: QUEUES.access, name: 'sync-hubs', everyMs: 5 * 60_000 },
  { queue: QUEUES.assistant, name: 'rescue-stuck', everyMs: 5 * 60_000 },
  { queue: QUEUES.assistant, name: 'close-idle', everyMs: 60 * 60_000 },
  { queue: QUEUES.assistant, name: 'purge-transcripts', everyMs: 24 * 60 * 60_000 },
  { queue: QUEUES.billing, name: 'tick', everyMs: 15 * 60_000 },
  { queue: QUEUES.billing, name: 'bulk-sweep', everyMs: 60_000 },
  { queue: QUEUES.billing, name: 'referral-rewards', everyMs: 60 * 60_000 },
  { queue: QUEUES.billing, name: 'saas-ops', everyMs: 60 * 60_000 },
  { queue: QUEUES.billing, name: 'retention', everyMs: 24 * 60 * 60_000 },
  { queue: QUEUES.billing, name: 'whats-new-digest', everyMs: 60 * 60_000 },
  { queue: QUEUES.billing, name: 'tax-tick', everyMs: 60_000 },
  { queue: QUEUES.billing, name: 'tax-days', everyMs: 6 * 60 * 60_000 },
  { queue: QUEUES.notifications, name: 'webhooks-deliver', everyMs: 10_000 },
  { queue: QUEUES.notifications, name: 'push-send', everyMs: 5_000 },
  { queue: QUEUES.notifications, name: 'sms-results', everyMs: 60_000 },
  { queue: QUEUES.notifications, name: 'sms-stock', everyMs: 60 * 60_000 },
  { queue: QUEUES.notifications, name: 'message-balances', everyMs: 15 * 60_000 },
  { queue: QUEUES.notifications, name: 'webhooks-purge', everyMs: 24 * 60 * 60_000 },
];

const TIMED = new Set(SCHEDULES.map((s) => `${s.queue}:${s.name}`));
/** A customer paid or is owed something: somebody must look now. */
const MONEY: QueueName[] = [QUEUES.payments, QUEUES.billing];
/** One wrong phone number is not a fault of NetPort; several failed messages in an hour may be. */
const SINGLE_MESSAGES = new Set(['sms', 'email']);
const MESSAGES_AN_HOUR = 5;

@Injectable()
export class WorkerHost implements OnApplicationShutdown {
  private readonly logger = new Logger(WorkerHost.name);
  private readonly workers: Worker[] = [];
  /** One connection for every worker's normal commands; each worker adds only its own blocking one. */
  private connection: ReturnType<typeof createRedis> | null = null;
  private beating: NodeJS.Timeout | undefined;

  constructor(
    private readonly payments: PaymentsProcessor,
    private readonly access: AccessProcessor,
    private readonly billing: BillingCycleProcessor,
    private readonly messaging: MessagingService,
    private readonly onboarding: RouterOnboardingService,
    private readonly discovery: DiscoveryService,
    private readonly reconciler: ReconcilerService,
    private readonly portal: PortalService,
    private readonly vouchers: AccessVouchersService,
    private readonly mfa: MfaService,
    private readonly correlator: CorrelatorService,
    private readonly compensation: CompensationService,
    private readonly bulk: BulkChangesService,
    private readonly routerUpdates: RouterUpdatesService,
    private readonly releases: RouterOsReleasesService,
    private readonly usage: UsageService,
    private readonly assistant: AssistantService,
    private readonly saasOps: SaasOpsService,
    private readonly whatsNew: WhatsNewService,
    private readonly retention: RetentionService,
    private readonly recycle: RecycleService,
    private readonly webhooks: WebhookSender,
    private readonly push: PushService,
    private readonly platformPayments: PlatformPaymentsService,
    private readonly alerts: AlertsService,
    private readonly connections: ConnectionsService,
    private readonly connectionPayments: ConnectionPaymentsService,
    private readonly moves: MovesService,
    private readonly smsResults: DeliveryResultsService,
    private readonly walletWarnings: WalletWarningsService,
    private readonly smsStock: SmsStockService,
    private readonly referralRewards: ReferralRewardsService,
    private readonly taxSender: TaxSender,
    private readonly taxDays: TaxDays,
    private readonly taxPractice: TaxPractice,
  ) {}

  private handlers(): Record<QueueName, Handler> {
    return {
      [QUEUES.payments]: (job) => {
        const d = job.data as Record<string, unknown>;
        if (job.name === 'platform-recheck') return this.platformPayments.recheckUnanswered();
        if (job.name === 'connections-sweep') return this.connectionPayments.sweep().then(async (r) => ({ ...r, reminded: await this.connections.remind(), moves: await this.moves.catchUp() }));
        if (job.name === 'connection-installed' || job.name === 'connection-connected') return this.connectionPayments.handle(job.name, d);
        return this.payments.handle(job.name, d);
      },
      [QUEUES.access]: (job) => {
        const d = job.data as { tenantId: string; commandId: string; check?: number };
        if (job.name === 'drain') return this.access.drain();
        if (job.name === 'prune-heartbeats') return this.onboarding.pruneHeartbeats();
        if (job.name === 'purge-discoveries') return this.discovery.purgeRaw();
        if (job.name === 'reconcile') return this.reconciler.reconcileAll();
        if (job.name === 'check-paid-access') return this.reconciler.checkPaidAccess();
        if (job.name === 'purge-portal-sessions') return this.portal.purgeExpired();
        if (job.name === 'purge-auth-challenges') return this.mfa.purgeExpiredChallenges();
        if (job.name === 'sweep-vouchers') return this.vouchers.sweep();
        if (job.name === 'correlate-incidents') return this.correlator.tick();
        if (job.name === 'router-updates') return this.routerUpdates.tick();
        if (job.name === 'routeros-releases') return this.releases.poll().then((fresh) => this.routerUpdates.alertSecurity(fresh));
        if (job.name === 'sync-hubs') return this.onboarding.syncHubs();
        if (job.name === 'usage-rollup') return this.usage.rollupAndPurge();
        if (job.name === 'reconcile-nas') return this.reconciler.reconcile(d.tenantId, (job.data as { nasId: string }).nasId);
        if (job.name === 'acs-check') return this.access.checkAcs(d.tenantId, d.commandId, d.check ?? 1);
        return this.access.execute(d.tenantId, d.commandId);
      },
      [QUEUES.notifications]: (job) => {
        if (job.name === 'sms') return this.messaging.processSmsJob(job.data as Parameters<MessagingService['processSmsJob']>[0]);
        if (job.name === 'email') return this.messaging.processEmailJob(job.data as Parameters<MessagingService['processEmailJob']>[0]);
        if (job.name === 'webhooks-deliver') return this.webhooks.deliverDue();
        if (job.name === 'push-send') return this.push.sendDue();
        if (job.name === 'sms-results') return this.smsResults.run();
        if (job.name === 'sms-stock') return this.smsStock.refresh();
        if (job.name === 'message-balances') return this.walletWarnings.sweep();
        if (job.name === 'webhooks-purge') return this.webhooks.purgeOld();
        return Promise.resolve(null);
      },
      [QUEUES.assistant]: (job) => {
        if (job.name === 'rescue-stuck') return this.assistant.rescueStuck();
        if (job.name === 'close-idle') return this.assistant.closeIdle();
        if (job.name === 'purge-transcripts') return this.assistant.purgeExpired();
        const d = job.data as { tenantId: string; conversationId: string; attempt?: number };
        return this.assistant.processConversation(d.tenantId, d.conversationId, d.attempt ?? 0);
      },
      [QUEUES.billing]: (job) => {
        if (job.name === 'compensation-apply') {
          const d = job.data as { tenantId: string; runId: string };
          return this.compensation.processApply(d.tenantId, d.runId);
        }
        if (job.name === 'bulk-change') {
          const d = job.data as { tenantId: string; bulkId: string };
          return this.bulk.process(d.tenantId, d.bulkId);
        }
        if (job.name === 'bulk-sweep') return this.bulk.sweep();
        if (job.name === 'retention') return Promise.all([this.retention.run(), this.recycle.eraseExpired()]).then(([r, erasedCustomers]) => ({ ...r, erasedCustomers }));
        if (job.name === 'referral-rewards') return this.referralRewards.run();
        if (job.name === 'saas-ops') return this.saasOps.runHourly();
        if (job.name === 'whats-new-digest') return this.whatsNew.sendDigests();
        if (job.name === 'tax-tick') return this.taxSender.tick();
        if (job.name === 'tax-days') return this.taxDays.run();
        if (job.name === 'tax-practice') return this.taxPractice.execute((job.data as { runId: string }).runId);
        return this.billing.handle(job.name, job.data as Record<string, unknown>);
      },
    };
  }

  /**
   * Redis connections are few on purpose (about 7 per server). The free Key Value plan allows
   * about 50, and during a deploy the old and new servers are connected at the same time.
   */
  async start(): Promise<void> {
    const concurrency: Record<QueueName, number> = { payments: 10, access: 4, notifications: 10, 'billing-cycle': 4, assistant: 8 };
    const connection = (this.connection = createRedis());
    for (const [queue, handler] of Object.entries(this.handlers()) as [QueueName, Handler][]) {
      const worker = new Worker(
        queue,
        // No ambient tenant: processors scope DB access explicitly (withTenant / asSystem).
        (job) => runWithStore({ requestId: `job:${queue}:${job.id}` }, () => handler(job)),
        { connection, prefix: QUEUE_PREFIX, concurrency: concurrency[queue] },
      );
      worker.on('failed', (job, err) => void this.onFailed(queue, job, err));
      worker.on('completed', (job) => void (TIMED.has(`${queue}:${job.name}`) && jobDone(`${queue}:${job.name}`)));
      worker.on('error', (err) => this.logger.error({ queue, err: err.message }, 'Worker error'));
      this.workers.push(worker);
    }
    // Schedules live in Redis once saved; the workers run them. Save them, then let go of the queues.
    for (const name of [...new Set(SCHEDULES.map((s) => s.queue))]) {
      const q = new Queue(name, { connection, prefix: QUEUE_PREFIX });
      q.on('error', (err) => this.logger.warn({ queue: name, err: err.message }, 'Scheduler queue error'));
      for (const s of SCHEDULES.filter((x) => x.queue === name)) {
        await watchJob(`${s.queue}:${s.name}`);
        await q.upsertJobScheduler(`${s.queue}:${s.name}`, { every: s.everyMs }, { name: s.name, data: {}, opts: { removeOnComplete: 100, removeOnFail: 100 } });
      }
      await q.close();
    }
    await beat();
    this.beating = setInterval(() => void beat(), BEAT_EVERY_MS);
    this.beating.unref();
    this.logger.log({ queues: Object.keys(this.handlers()) }, 'Workers started');
  }

  /** Every try is logged; people hear of a job only when BullMQ has given it up. */
  async onFailed(queue: QueueName, job: Job | undefined, err: Error): Promise<void> {
    this.logger.warn({ queue, job: job?.name, id: job?.id, attempts: job?.attemptsMade, err: err.message }, 'Job failed');
    // No job: it hung, and BullMQ dropped it after the last try.
    if (job && !job.finishedOn) return;
    const name = `${queue}:${job?.name ?? 'unknown'}`;
    // It runs again by itself; WatchService tells when it stays without a good run.
    if (TIMED.has(name)) return jobError(name, scrubText(err.message));
    if (job && SINGLE_MESSAGES.has(job.name) && !(await this.alerts.burst(name, 3600, MESSAGES_AN_HOUR))) return;
    await this.alerts.notify({
      kind: 'jobs.failed',
      key: `jobs.failed:${name}`,
      title: `Background job ${name} was given up`,
      body: `NetPort tried ${job?.attemptsMade ?? 'several'} times and stopped: ${err.message.slice(0, 300)}. First step: look for this job id in the worker's logs in Render. More of the same job may fail; they are not reported one by one.`,
      severity: MONEY.includes(queue) ? 'critical' : 'warning',
      tenantId: (job?.data as { tenantId?: string } | undefined)?.tenantId,
      metadata: { jobId: job?.id },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.beating);
    await Promise.all(this.workers.map((w) => w.close()));
    await this.connection?.quit().catch(() => undefined);
    await closeRedis();
  }
}
