import { Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';

const BATCH = 5_000;

/**
 * Daily clean-up of rows that only matter for a while. Without it these tables outgrow the real
 * data, and personal data is kept for no reason. Payments, M-Pesa callbacks, invoices and audit
 * logs are records the ISP must keep (three years and more) and are never removed here.
 */
const RULES: { table: string; where: SQL }[] = [
  { table: 'otp_codes', where: sql`expires_at < now() - interval '7 days'` },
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
];

@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(private readonly db: DatabaseService) {}

  /** Small batches, each in its own transaction, so it never blocks live traffic for long. */
  async run(): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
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
    this.logger.log(removed, 'Removed expired rows');
    return removed;
  }
}
