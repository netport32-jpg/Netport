import { Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';

const BATCH = 5_000;

/** Closed, or never booked, and nothing changed for 90 days. */
const STALE_REQUEST = sql`updated_at < now() - interval '90 days' and (status = 'cancelled' or (status in ('new', 'contacted', 'no_coverage') and customer_id is null))`;

/**
 * Daily clean-up of rows that only matter for a while. Without it these tables outgrow the real
 * data, and personal data is kept for no reason. Payments, M-Pesa callbacks, invoices and audit
 * logs are records the ISP must keep (three years and more) and are never removed here.
 */
const RULES: { table: string; where: SQL }[] = [
  { table: 'otp_codes', where: sql`expires_at < now() - interval '7 days'` },
  { table: 'sign_in_guesses', where: sql`started_at < now() - interval '1 day'` },
  {
    table: 'sessions',
    where: sql`expires_at < now() - interval '30 days' or revoked_at < now() - interval '90 days'`,
  },
  {
    table: 'notifications',
    where: sql`created_at < now() - interval '12 months'`,
  },
  {
    table: 'access_commands',
    where: sql`status in ('applied', 'skipped', 'failed') and created_at < now() - interval '6 months'`,
  },
  // Closed requests, and ones that never led to a visit: people who did not become customers.
  { table: 'connection_requests', where: STALE_REQUEST },
];

@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(private readonly db: DatabaseService) {}

  /** Small batches, each in its own transaction, so it never blocks live traffic for long. */
  async run(): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
    // First the friend's details on the invite they used, unless they became a customer or asked again since.
    await this.db.asMaintenance((tx) =>
      tx.execute(sql`
        update referrals set referee_name = null, referee_email = null, referee_phone = null
        where referee_customer_id is null
          and id in (select referral_id from connection_requests where ${STALE_REQUEST})
          and id not in (select referral_id from connection_requests where referral_id is not null and not (${STALE_REQUEST}))`),
    );
    for (const rule of RULES) {
      let total = 0;
      for (;;) {
        const n = await this.db.asMaintenance(async (tx) => {
          const table = sql.identifier(rule.table);
          const res = await tx.execute(
            sql`delete from ${table} where id in (select id from ${table} where ${rule.where} limit ${BATCH})`,
          );
          return res.rowCount ?? 0;
        });
        total += n;
        if (n < BATCH) break;
      }
      removed[rule.table] = total;
    }
    // The record that a message was sent stays; what it said does not.
    for (let n = BATCH, total = 0; n === BATCH; removed.message_texts = total) {
      n = await this.db.asMaintenance(async (tx) => {
        const res = await tx.execute(sql`update message_delivery_logs set body_enc = null where id in (
          select id from message_delivery_logs where body_enc is not null and created_at < now() - interval '90 days' limit ${BATCH})`);
        return res.rowCount ?? 0;
      });
      total += n;
    }
    this.logger.log(removed, 'Removed expired rows');
    return removed;
  }
}
