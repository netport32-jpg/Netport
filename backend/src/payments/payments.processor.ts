import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { payments } from '../database/schema';
import { MpesaCallbacksService } from './mpesa/callbacks.service';
import { MissedPaymentsService } from './mpesa/missed-payments.service';
import { PaymentDecisionsService } from './payment-decisions.service';
import { PaymentsService, STK_RECHECK_MAX_QUERIES, STK_RECHECK_WINDOW_MS } from './payments.service';

const SWEEP_PARALLEL = 10;

async function inBatches<T>(items: T[], fn: (item: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += SWEEP_PARALLEL) await Promise.all(items.slice(i, i + SWEEP_PARALLEL).map(fn));
}

@Injectable()
export class PaymentsProcessor {
  private readonly logger = new Logger(PaymentsProcessor.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly payments: PaymentsService,
    private readonly callbacks: MpesaCallbacksService,
    private readonly decisions: PaymentDecisionsService,
    private readonly missed: MissedPaymentsService,
  ) {}

  async handle(name: string, data: Record<string, unknown>): Promise<unknown> {
    const tenantId = typeof data.tenantId === 'string' ? data.tenantId : '';
    const paymentId = typeof data.paymentId === 'string' ? data.paymentId : '';
    switch (name) {
      case 'stk-query':
        return this.payments.queryStk(tenantId, paymentId);
      case 'stk-expire':
        await this.settleOrExpire(tenantId, paymentId);
        return 'done';
      case 'sweep':
        return this.sweep();
      default:
        this.logger.warn({ name }, 'Unknown payments job');
        return null;
    }
  }

  /** One last status check before giving up. */
  private async settleOrExpire(tenantId: string, paymentId: string): Promise<void> {
    if ((await this.payments.queryStk(tenantId, paymentId).catch(() => 'pending')) === 'pending') {
      await this.payments.expireStk(tenantId, paymentId);
    }
  }

  /**
   * Safety net for lost jobs and callbacks: finish callbacks that failed half-way, settle or expire
   * overdue STK payments, ask again about prompts that expired without an answer, and fail pushes
   * that never reached Daraja.
   */
  async sweep(): Promise<{ expired: number; failed: number; recovered: number; rechecked: number }> {
    const { recovered } = await this.callbacks.retryUnfinished();

    const overdue = await this.db.asSystem((tx) =>
      tx
        .select({ id: payments.id, tenantId: payments.tenantId })
        .from(payments)
        .where(and(inArray(payments.status, ['processing', 'pending']), lt(payments.expiresAt, new Date(Date.now() - 60_000))))
        .limit(500),
    );
    await inBatches(overdue, (p) => this.settleOrExpire(p.tenantId, p.id));

    const unanswered = await this.db.asSystem((tx) =>
      tx
        .select({ id: payments.id, tenantId: payments.tenantId })
        .from(payments)
        .where(
          and(
            eq(payments.status, 'expired'),
            eq(payments.method, 'stk'),
            isNotNull(payments.checkoutRequestId),
            lt(payments.queryAttempts, STK_RECHECK_MAX_QUERIES),
            gt(payments.expiresAt, new Date(Date.now() - STK_RECHECK_WINDOW_MS)),
            lt(payments.updatedAt, new Date(Date.now() - 20 * 60_000)),
          ),
        )
        .limit(200),
    );
    await inBatches(unanswered, (p) => this.payments.queryStk(p.tenantId, p.id, true).catch(() => undefined));

    const stuck = await this.db.asSystem((tx) =>
      tx
        .update(payments)
        .set({ status: 'failed', failureReason: 'STK request was not sent' })
        .where(and(sql`${payments.status} = 'pending'`, sql`${payments.method} = 'stk'`, isNull(payments.checkoutRequestId), lt(payments.createdAt, new Date(Date.now() - 2 * 60_000))))
        .returning({ id: payments.id }),
    );
    await this.decisions.alertHeld().catch((err: unknown) => this.logger.error({ err }, 'Held payments: could not tell the ISP'));
    await this.decisions.erasePayers().catch((err: unknown) => this.logger.error({ err }, 'Could not remove personal data from payments'));
    await this.missed.checkDue().catch((err: unknown) => this.logger.error({ err }, 'Could not ask M-Pesa for missed payments'));
    if (overdue.length || stuck.length) this.logger.log({ expired: overdue.length, failed: stuck.length }, 'Payment sweep');
    return { expired: overdue.length, failed: stuck.length, recovered, rechecked: unanswered.length };
  }
}