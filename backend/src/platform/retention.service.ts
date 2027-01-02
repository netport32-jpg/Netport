import { Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { notHeld } from '../common/legal-hold';
import { DatabaseService } from '../database/database.service';
import { recordRules, type RecordRuleKey } from '../database/schema';

const BATCH = 5_000;

/** Closed, or never booked, and nothing changed for 90 days. */
const STALE_REQUEST = sql`updated_at < now() - interval '90 days' and (status = 'cancelled' or (status in ('new', 'contacted', 'no_coverage') and customer_id is null))`;

const TWO_YEARS = sql`now() - interval '2 years'`;
const held = (table: string, customer: 'customer_id' | null) => notHeld(sql`${sql.identifier(table)}.tenant_id`, customer && sql`${sql.identifier(table)}.customer_id`);

interface Rule {
  table: string;
  where: SQL;
  /** Off until NetPort's owner switches it on, after seeing how much it would remove. */
  key?: RecordRuleKey;
}

/**
 * Daily clean-up of rows that only matter for a while. Without it these tables outgrow the real
 * data, and personal data is kept for no reason. Payments, M-Pesa callbacks, invoices, credits and
 * expenses are kept (seven years is the promise) and are never removed here: see MONEY_TABLES.
 * A legal hold keeps everything about that customer or ISP.
 */
const RULES: Rule[] = [
  { table: 'otp_codes', where: sql`expires_at < now() - interval '7 days'` },
  { table: 'sign_in_guesses', where: sql`started_at < now() - interval '1 day'` },
  {
    table: 'sessions',
    where: sql`expires_at < now() - interval '30 days' or revoked_at < now() - interval '90 days'`,
  },
  {
    table: 'notifications',
    where: sql`created_at < now() - interval '12 months' and ${held('notifications', 'customer_id')}`,
  },
  {
    table: 'access_commands',
    where: sql`status in ('applied', 'skipped', 'failed') and created_at < now() - interval '6 months'`,
  },
  // Closed requests, and ones that never led to a visit: people who did not become customers.
  { table: 'connection_requests', where: sql`${STALE_REQUEST} and ${held('connection_requests', null)}` },
  { key: 'closed_tickets', table: 'tickets', where: sql`status in ('resolved', 'closed') and greatest(resolved_at, updated_at) < now() - interval '3 years' and ${held('tickets', 'customer_id')}` },
  { key: 'message_records', table: 'message_delivery_logs', where: sql`created_at < ${TWO_YEARS} and ${held('message_delivery_logs', 'customer_id')}` },
];

/** Kept seven years. Nothing in NetPort removes them by age; a test checks that no rule above ever names one. */
export const MONEY_TABLES = [
  'payments', 'payment_events', 'payment_decisions', 'invoices', 'customer_credits', 'reversal_requests', 'mpesa_callbacks', 'expenses', 'sales_documents',
  'platform_invoices', 'platform_payments', 'tenant_message_ledger', 'assistant_ledger', 'service_extensions', 'tax_documents', 'tax_day_checks',
];
export const RULE_TABLES = RULES.map((r) => r.table);

const OPTIONAL: { key: RecordRuleKey; label: string; keep: string }[] = [
  { key: 'closed_tickets', label: 'Tickets and complaints', keep: '3 years after they are closed' },
  { key: 'message_records', label: 'The record that an SMS or email was sent', keep: '2 years' },
  { key: 'activity_log', label: 'Activity and security logs', keep: '2 years' },
];

export interface RecordRuleDto {
  key: RecordRuleKey;
  label: string;
  keep: string;
  enabled: boolean;
  changedBy: string | null;
  changedAt: string | null;
  /** What tonight's run would remove if the rule were on now. */
  wouldRemove: number;
  /** Old enough to go, but a legal hold keeps them. */
  keptByHold: number;
}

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
    const on = new Set((await this.settings()).filter((r) => r.enabled).map((r) => r.key));
    for (const rule of RULES) {
      if (rule.key && !on.has(rule.key)) continue;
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
          select id from message_delivery_logs where body_enc is not null and created_at < now() - interval '90 days' and ${held('message_delivery_logs', 'customer_id')} limit ${BATCH})`);
        return res.rowCount ?? 0;
      });
      total += n;
    }
    // The activity log cannot be deleted from by the app. The database does it itself, and checks the rule, the age and the holds again.
    for (let n = BATCH, total = 0; n === BATCH && on.has('activity_log'); removed.audit_logs = total) {
      n = await this.db.asMaintenance(async (tx) => Number((await tx.execute<{ n: number }>(sql`select erase_old_activity(${BATCH}) as n`)).rows[0]?.n ?? 0));
      total += n;
    }
    this.logger.log(removed, 'Removed expired rows');
    return removed;
  }

  private settings() {
    return this.db.asSystem((tx) => tx.select().from(recordRules));
  }

  /** The three rules the owner decides about, with what each would remove today. Counts only; changes nothing. */
  async rules(): Promise<RecordRuleDto[]> {
    const saved = new Map((await this.settings()).map((r) => [r.key, r]));
    const due: Record<RecordRuleKey, [free: SQL, old: SQL]> = {
      closed_tickets: [held('tickets', 'customer_id'), sql`tickets where status in ('resolved', 'closed') and greatest(resolved_at, updated_at) < now() - interval '3 years'`],
      message_records: [held('message_delivery_logs', 'customer_id'), sql`message_delivery_logs where created_at < ${TWO_YEARS}`],
      activity_log: [notHeld(sql.raw('audit_logs.tenant_id'), 'any'), sql`audit_logs where created_at < ${TWO_YEARS}`],
    };
    const out: RecordRuleDto[] = [];
    for (const r of OPTIONAL) {
      const [free, old] = due[r.key];
      const n = await this.db.asMaintenance(async (tx) => (await tx.execute<{ go: number; stay: number }>(sql`select count(*) filter (where ${free})::int as go, count(*) filter (where not (${free}))::int as stay from ${old}`)).rows[0]);
      const s = saved.get(r.key);
      out.push({ ...r, enabled: !!s?.enabled, changedBy: s?.changedByName ?? null, changedAt: s?.changedAt.toISOString() ?? null, wouldRemove: n.go, keptByHold: n.stay });
    }
    return out;
  }

  async setRule(key: RecordRuleKey, enabled: boolean, by: { name: string }): Promise<RecordRuleDto[]> {
    const values = { enabled, changedByName: by.name, changedAt: new Date() };
    await this.db.asSystem((tx) => tx.insert(recordRules).values({ key, ...values }).onConflictDoUpdate({ target: recordRules.key, set: values }));
    return this.rules();
  }
}
