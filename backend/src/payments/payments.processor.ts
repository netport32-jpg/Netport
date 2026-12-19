import { Injectable, Logger } from '@nestjs/common';
import { and, inArray, isNull, lt, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { payments } from '../database/schema';
import { PaymentsService } from './payments.service';

@Injectable()
export class PaymentsProcessor {
  private readonly logger = new Logger(PaymentsProcessor.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly payments: PaymentsService,
  ) {}

  async handle(name: string, data: Record<string, unknown>): Promise<unknown> {
    const tenantId = typeof data.tenantId === 'string' ? data.tenantId : '';
    const paymentId = typeof data.paymentId === 'string' ? data.paymentId : '';
    switch (name) {
      case 'stk-query':
        return this.payments.queryStk(tenantId, paymentId);
      case 'stk-expire':
        // One last status check before giving up.
        if ((await this.payments.queryStk(tenantId, paymentId).catch(() => 'pending')) === 'pending') {
          await this.payments.expireStk(tenantId, paymentId);
        }
        return 'done';
      case 'sweep':
        return this.sweep();
      default:
        this.logger.warn({ name }, 'Unknown payments job');
        return null;
    }
  }

  /** Safety net for lost jobs: expire overdue STK payments, fail pushes that never reached Daraja. */
  async sweep(): Promise<{ expired: number; failed: number }> {
    const overdue = await this.db.asSystem((tx) =>
      tx
        .select({ id: payments.id, tenantId: payments.tenantId })
        .from(payments)
        .where(and(inArray(payments.status, ['processing', 'pending']), lt(payments.expiresAt, new Date(Date.now() - 60_000))))
        .limit(500),
    );
    for (const p of overdue) await this.payments.expireStk(p.tenantId, p.id);

    const stuck = await this.db.asSystem((tx) =>
      tx
        .update(payments)
        .set({ status: 'failed', failureReason: 'STK request was not sent' })
        .where(and(sql`${payments.status} = 'pending'`, sql`${payments.method} = 'stk'`, isNull(payments.checkoutRequestId), lt(payments.createdAt, new Date(Date.now() - 2 * 60_000))))
        .returning({ id: payments.id }),
    );
    if (overdue.length || stuck.length) this.logger.log({ expired: overdue.length, failed: stuck.length }, 'Payment sweep');
    return { expired: overdue.length, failed: stuck.length };
  }
}