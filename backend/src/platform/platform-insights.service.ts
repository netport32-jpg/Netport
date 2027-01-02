import { Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { notDemo, REAL_ISPS } from './demo';
import { DatabaseService } from '../database/database.service';
import { platformUsers, type PlatformRole } from '../database/schema';
import { conflict, notFound } from '../common/errors';
import { env } from '../config/env';
import type { PlatformOwnerPrincipal } from '../common/principal';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[]));
const num = (v: unknown) => Number(v ?? 0);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === 'string' && v ? v : null);

/**
 * Every ISP's message balance in cents, with what the server version that counts SMS changed since
 * (the same sum as `drift` in messaging/wallet-rules.ts), and the price of one SMS in cents.
 */
export const WALLETS = sql`(select tenant_id,
  balance_cents + ceil((balance_segments - converted_segments) * price_kes_per_segment::numeric * 100) as cents,
  floor(price_kes_per_segment::numeric * 100) as price from tenant_message_balances)`;

/**
 * The owner's view across ISPs: what's going wrong inside one ISP, money owed in service
 * (credits sold but not used), revenue month by month, and how trials turn into customers.
 */
@Injectable()
export class PlatformInsightsService {
  constructor(private readonly db: DatabaseService) {}

  /** Everything failing inside one ISP over the last few days, in one place, for support. */
  async diagnostics(tenantId: string, days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    return this.db.withTenant(tenantId, async (tx) => {
      const q = async (query: ReturnType<typeof sql>) => rowsOf(await tx.execute(query));
      const [sms, smsRecent, pay, payRecent, callbacks, access, accessRecent, bot, hooks, routers, incidents, imports] = await Promise.all([
        q(sql`select status, count(*)::int as n from message_delivery_logs where tenant_id = ${tenantId} and created_at >= ${since} group by status`),
        q(sql`select created_at, channel, provider, to_masked, error from message_delivery_logs where tenant_id = ${tenantId} and created_at >= ${since} and status = 'failed' order by created_at desc limit 10`),
        q(sql`select status, count(*)::int as n from payments where tenant_id = ${tenantId} and created_at >= ${since} group by status`),
        q(sql`select created_at, provider, amount, failure_reason from payments where tenant_id = ${tenantId} and created_at >= ${since} and status in ('failed','rejected') order by created_at desc limit 10`),
        q(sql`select result, count(*)::int as n, max(error) as last_error from mpesa_callbacks where tenant_id = ${tenantId} and created_at >= ${since} and result in ('rejected','error') group by result`),
        q(sql`select status, count(*)::int as n from access_commands where tenant_id = ${tenantId} and created_at >= ${since} group by status`),
        q(sql`select created_at, action, last_error from access_commands where tenant_id = ${tenantId} and created_at >= ${since} and status = 'failed' order by created_at desc limit 10`),
        q(sql`select handoff_reason as reason, count(*)::int as n from assistant_conversations where tenant_id = ${tenantId} and handoff_at >= ${since} and handoff_reason is not null group by handoff_reason`),
        q(sql`select status, count(*)::int as n, max(last_error) as last_error from webhook_deliveries where tenant_id = ${tenantId} and created_at >= ${since} group by status`),
        q(sql`select name, status, last_seen_at, last_heartbeat_at, last_error from nas_devices where tenant_id = ${tenantId} order by name`),
        q(sql`select title, status, created_at from incidents where tenant_id = ${tenantId} and status <> 'resolved' order by created_at desc limit 10`),
        q(sql`select file_name, status, error_count, created_at from import_runs where tenant_id = ${tenantId} and created_at >= ${since} and (status = 'failed' or error_count > 0) order by created_at desc limit 5`),
      ]);
      const counts = (rows: Row[], key = 'status') => Object.fromEntries(rows.map((r) => [String(r[key]), num(r.n)]));
      const smsC = counts(sms);
      const payC = counts(pay);
      const accC = counts(access);
      const issues: string[] = [];
      if ((smsC.failed ?? 0) > 0) issues.push(`${smsC.failed} SMS failed to send`);
      if ((smsC.skipped_unpaid ?? 0) > 0) issues.push(`${smsC.skipped_unpaid} SMS not sent: the message balance was too low`);
      if ((payC.failed ?? 0) > 0) issues.push(`${payC.failed} customer payments failed`);
      if (callbacks.length) issues.push(`${callbacks.reduce((s, r) => s + num(r.n), 0)} M-Pesa callbacks rejected or errored`);
      if ((accC.failed ?? 0) > 0) issues.push(`${accC.failed} router commands failed (suspend/restore may be out of step)`);
      const botErrors = bot.filter((r) => r.reason === 'assistant_error').reduce((s, r) => s + num(r.n), 0);
      if (botErrors) issues.push(`${botErrors} assistant chats failed with an error`);
      const offline = routers.filter((r) => r.status === 'offline');
      if (offline.length) issues.push(`${offline.length} router(s) offline: ${offline.map((r) => String(r.name)).slice(0, 3).join(', ')}`);
      return {
        days,
        issues,
        sms: { counts: smsC, recentFailures: smsRecent.map((r) => ({ at: iso(r.created_at), channel: r.channel, provider: r.provider, to: r.to_masked, error: r.error })) },
        payments: { counts: payC, recentFailures: payRecent.map((r) => ({ at: iso(r.created_at), provider: r.provider, amount: num(r.amount), reason: r.failure_reason })) },
        mpesaCallbacks: callbacks.map((r) => ({ result: r.result, count: num(r.n), lastError: r.last_error })),
        routerCommands: { counts: accC, recentFailures: accessRecent.map((r) => ({ at: iso(r.created_at), action: r.action, error: r.last_error })) },
        assistantHandoffs: bot.map((r) => ({ reason: r.reason, count: num(r.n) })),
        webhooks: hooks.map((r) => ({ status: r.status, count: num(r.n), lastError: r.last_error })),
        routers: routers.map((r) => ({ name: r.name, status: r.status, lastSeenAt: iso(r.last_seen_at), lastHeartbeatAt: iso(r.last_heartbeat_at), lastError: r.last_error })),
        openIncidents: incidents.map((r) => ({ title: r.title, status: r.status, at: iso(r.created_at) })),
        imports: imports.map((r) => ({ file: r.file_name, status: r.status, errors: num(r.error_count), at: iso(r.created_at) })),
      };
    });
  }

  /**
   * Money: credits sold but not yet used (a debt in service; keep that much prepaid with the
   * SMS and AI providers), revenue by month, and the trial funnel.
   */
  async money() {
    return this.db.asSystem(async (tx) => {
      const [liab] = rowsOf(
        await tx.execute(sql`
          select
            coalesce((select sum(greatest(b.cents, 0)) / 100.0 from ${WALLETS} b join tenants t on t.id = b.tenant_id where t.deleted_at is null and ${notDemo()}), 0) as sms_kes,
            coalesce((select sum(case when b.price > 0 then floor(greatest(b.cents, 0) / b.price) else 0 end) from ${WALLETS} b join tenants t on t.id = b.tenant_id where t.deleted_at is null and ${notDemo()}), 0) as sms_segments,
            coalesce((select sum(a.balance_credits) from assistant_balances a join tenants t on t.id = a.tenant_id where t.deleted_at is null and ${notDemo()}), 0) as ai_credits,
            coalesce((
              select sum(credit) from (
                select greatest(0,
                  coalesce(sum(coalesce((billing_basis->>'creditKes')::int, amount_kes)) filter (where status = 'paid' and billing_basis->>'kind' = 'advance'), 0)
                  - coalesce(sum((billing_basis->>'creditAppliedKes')::int) filter (where status <> 'void' and billing_basis ? 'creditAppliedKes'), 0)) as credit
                from platform_invoices where tenant_id in (select id from tenants where deleted_at is null and demo_since is null) group by tenant_id) c), 0) as advance_kes`),
      );
      const months = rowsOf(
        await tx.execute(sql`
          select to_char(date_trunc('month', paid_at at time zone 'Africa/Nairobi'), 'YYYY-MM') as month, kind, sum(amount_kes)::bigint as kes
          from platform_payments where status = 'success' and paid_at >= now() - interval '12 months' and tenant_id in ${REAL_ISPS}
          group by 1, 2 order by 1`),
      );
      const invoiced = rowsOf(
        await tx.execute(sql`
          select to_char(period_start at time zone 'Africa/Nairobi', 'YYYY-MM') as month, sum(coalesce((billing_basis->>'grossKes')::int, amount_kes))::bigint as kes, count(*)::int as n
          from platform_invoices where status <> 'void' and billing_basis ? 'periodLabel' and period_start >= now() - interval '13 months' and tenant_id in ${REAL_ISPS}
          group by 1 order by 1`),
      );
      const funnel = rowsOf(
        await tx.execute(sql`
          select to_char(date_trunc('month', t.created_at at time zone 'Africa/Nairobi'), 'YYYY-MM') as month,
            count(*)::int as signups,
            count(*) filter (where exists (select 1 from platform_payments p where p.tenant_id = t.id and p.status = 'success'))::int as paid,
            count(*) filter (where t.status in ('cancelled','purge_scheduled') or t.deleted_at is not null)::int as left
          from tenants t where t.created_at >= now() - interval '12 months' and ${notDemo()}
          group by 1 order by 1`),
      );
      const byMonth = new Map<string, Record<string, number>>();
      for (const r of months) {
        const m = String(r.month);
        const row = byMonth.get(m) ?? {};
        row[String(r.kind)] = num(r.kes);
        byMonth.set(m, row);
      }
      const aiCredits = num(liab?.ai_credits);
      return {
        owedInService: {
          smsKes: Math.round(num(liab?.sms_kes)),
          smsSegments: num(liab?.sms_segments),
          aiKes: Math.round(aiCredits / 100),
          aiCostUsdEstimate: Math.round((aiCredits / 100 / env.ASSISTANT_KES_PER_USD / env.ASSISTANT_MARKUP) * 100) / 100,
          advanceKes: Math.round(num(liab?.advance_kes)),
        },
        cashByMonth: [...byMonth.entries()].map(([month, kinds]) => ({ month, ...kinds, total: Object.values(kinds).reduce((a, b) => a + b, 0) })),
        invoicedByMonth: invoiced.map((r) => ({ month: String(r.month), kes: num(r.kes), invoices: num(r.n) })),
        trialFunnel: funnel.map((r) => ({ month: String(r.month), signups: num(r.signups), paid: num(r.paid), left: num(r.left) })),
      };
    });
  }

  // ---------------------------------------------------------------- the NetPort team

  async listTeam() {
    const rows = await this.db.asSystem((tx) => tx.select().from(platformUsers).orderBy(asc(platformUsers.createdAt)));
    return rows.map((u) => ({
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      status: u.status,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
    }));
  }

  /** Change someone's role or switch their access off. There is always at least one active owner. */
  async updateMember(actor: PlatformOwnerPrincipal, id: string, patch: { role?: PlatformRole; status?: 'active' | 'disabled' }) {
    if (id === actor.id) throw conflict('NOT_YOURSELF', "You can't change your own role or access. Ask another owner.");
    return this.db.asSystem(async (tx) => {
      const [u] = await tx.select().from(platformUsers).where(eq(platformUsers.id, id)).for('update');
      if (!u) throw notFound('Team member', 'MEMBER_NOT_FOUND');
      const losingOwner = u.role === 'owner' && u.status === 'active' && ((patch.role && patch.role !== 'owner') || patch.status === 'disabled');
      if (losingOwner) {
        const [o] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(platformUsers)
          .where(and(eq(platformUsers.role, 'owner'), eq(platformUsers.status, 'active'), ne(platformUsers.id, id)));
        if (!o || o.n < 1) throw conflict('LAST_OWNER', 'NetPort must keep at least one active owner.');
      }
      const status = patch.status ?? (u.status === 'invited' ? 'invited' : u.status);
      const [row] = await tx
        .update(platformUsers)
        .set({ ...(patch.role ? { role: patch.role } : {}), status, updatedAt: new Date() })
        .where(eq(platformUsers.id, id))
        .returning();
      if (patch.status === 'disabled') {
        // Signed out everywhere at once.
        await tx.execute(sql`update sessions set revoked_at = now(), revoked_reason = 'disabled' where principal_type = 'platform_owner' and principal_id = ${id} and revoked_at is null`);
      }
      return { id: row.id, email: row.email, fullName: row.fullName, role: row.role, status: row.status };
    });
  }
}
