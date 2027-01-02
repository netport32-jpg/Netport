import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { taxOpen } from '../tax/tax-open';
import { DatabaseService } from '../database/database.service';
import { csvRow } from '../common/csv';
import { buildZip, type ZipEntry } from '../common/zip';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[]));

/** Rows per table in one export; anything above is cut and the README says so. */
const ROW_CAP = 100_000;

/**
 * Never exported: sign-in material, one-time codes, router telemetry and files kept as bytes.
 * Everything else that belongs to the ISP is (new tables are picked up automatically).
 */
const SKIP_TABLES = new Set([
  'sessions',
  'auth_tokens',
  'otp_codes',
  'invites',
  'mfa_factors',
  'mfa_recovery_codes',
  'auth_challenges',
  'router_onboarding_tokens',
  'router_heartbeats',
  'router_discovery_parts',
  'stored_files',
  'push_subscriptions',
  'support_access_grants',
]);

/** Secrets inside otherwise exportable tables: encrypted passwords, keys, hashes and tokens. */
const SECRET_COLUMN = /(_enc|_hash|secret|password|_token)$/;

const cell = (v: unknown): string | number | boolean | null => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'bigint') return v.toString();
  return v as string | number | boolean;
};

/** Everything an ISP owns, as one zip of CSV files: theirs to keep, or to take elsewhere. */
@Injectable()
export class DataExportService {
  private readonly logger = new Logger(DataExportService.name);

  constructor(private readonly db: DatabaseService) {}

  async build(tenantId: string): Promise<{ filename: string; zip: Buffer; tables: number; rows: number }> {
    const tables = await this.db.asSystem(async (tx) => {
      const r = await tx.execute(sql`
        select c.table_name as name
        from information_schema.columns c
        join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
        where c.table_schema = 'public' and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE'
        order by c.table_name`);
      return rowsOf(r)
        .map((x) => String(x.name))
        .filter((n) => !SKIP_TABLES.has(n) && !n.startsWith('__'));
    });

    const withTax = await this.db.withTenant(tenantId, (tx) => taxOpen(tx, tenantId));
    const entries: ZipEntry[] = [];
    const summary: string[] = [];
    let total = 0;
    const [tenant] = await this.db.asSystem(async (tx) =>
      rowsOf(await tx.execute(sql`select id, name, slug, country, owner_name, owner_email, owner_phone, plan_tier, status, created_at from tenants where id = ${tenantId}`)),
    );
    entries.push({ name: 'workspace.csv', data: this.toCsv(tenant ? [tenant] : []) });

    for (const table of tables) {
      if (!withTax && table.startsWith('tax_')) continue;
      const rows = await this.db.withTenant(tenantId, async (tx) =>
        rowsOf(await tx.execute(sql`select * from ${sql.identifier(table)} where tenant_id = ${tenantId} limit ${ROW_CAP + 1}`)),
      );
      if (!rows.length) continue;
      const cut = rows.length > ROW_CAP;
      const kept = cut ? rows.slice(0, ROW_CAP) : rows;
      if (table === 'customers' && !withTax) for (const r of kept) delete r.kra_pin;
      entries.push({ name: `${table}.csv`, data: this.toCsv(kept) });
      summary.push(`${table}.csv: ${kept.length.toLocaleString('en-KE')} rows${cut ? ' (first 100,000 only; ask NetPort support for the rest)' : ''}`);
      total += kept.length;
    }

    const stamp = new Date().toISOString().slice(0, 10);
    entries.unshift({
      name: 'README.txt',
      data: [
        `NetPort data export for ${typeof tenant?.name === 'string' ? tenant.name : 'your workspace'}, made ${new Date().toISOString()}.`,
        '',
        'Each file is one table, as CSV (UTF-8, comma separated, first row = column names).',
        'Dates are in UTC (ISO 8601). Amounts are in KES unless a column says otherwise.',
        'Not included, for security: passwords, API keys, router secrets and sign-in tokens.',
        'Ids link the files together: customers.id = subscriptions.customer_id = payments.customer_id, and so on.',
        '',
        ...summary,
      ].join('\r\n'),
    });
    this.logger.log({ tenantId, tables: entries.length - 2, rows: total }, 'Data export built');
    return { filename: `netport-export-${typeof tenant?.slug === 'string' ? tenant.slug : tenantId}-${stamp}.zip`, zip: buildZip(entries), tables: entries.length - 2, rows: total };
  }

  private toCsv(rows: Row[]): string {
    if (!rows.length) return '';
    const cols = Object.keys(rows[0]).filter((c) => !SECRET_COLUMN.test(c));
    const out = [csvRow(cols)];
    for (const r of rows) out.push(csvRow(cols.map((c) => cell(r[c]))));
    return '\uFEFF' + out.join('\r\n');
  }
}
