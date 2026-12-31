import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { badRequest } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { assistantBalances, assistantConversations, assistantLedger, assistantSettings, tenants, type AssistantLedgerReason } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { tenantUrl } from '../tenancy/portal-url';
import { costMicroUsd, creditsFor, type TokenUsage } from './pricing';

/** Low-balance email when credits fall below this (KES 100). */
const LOW_BALANCE_CREDITS = 10_000;
const LOW_ALERT_COOLDOWN_MS = 24 * 3_600_000;

/** BYO usage has no NetPort charge: it is measured at provider cost (no markup) in the same unit. */
const byoCredits = (costMicro: number) => creditsFor(costMicro, env.ASSISTANT_KES_PER_USD, 1);

/** Start of the current calendar month in Nairobi, as an instant. */
const MONTH_START = sql`(date_trunc('month', now() at time zone 'Africa/Nairobi') at time zone 'Africa/Nairobi')`;

export type SpendBlock = 'no_credits' | 'monthly_cap' | null;

/**
 * Prepaid assistant credits (1 credit = KES 0.01), metered per model call from the
 * provider's token usage (§19.2). BYO-key ISPs pay their provider: we charge 0 credits but
 * still meter the cost, and their monthly and per-conversation caps apply to it.
 */
@Injectable()
export class AssistantCreditsService {
  private readonly logger = new Logger(AssistantCreditsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
  ) {}

  private async ensure(tx: Tx, tenantId: string) {
    await tx.insert(assistantBalances).values({ tenantId }).onConflictDoNothing();
  }

  /** This month's usage: credits charged by NetPort, and BYO-key usage at provider cost. */
  private async monthSpend(tx: Tx, tenantId: string) {
    const [m] = await tx
      .select({
        managed: sql<number>`coalesce(-sum(${assistantLedger.credits}), 0)::int`,
        byoCost: sql<string>`coalesce(sum(${assistantLedger.costMicroUsd}) filter (where ${assistantLedger.credits} = 0), 0)::text`,
      })
      .from(assistantLedger)
      .where(and(eq(assistantLedger.tenantId, tenantId), eq(assistantLedger.reason, 'usage'), gte(assistantLedger.createdAt, MONTH_START)));
    const byoCost = Number(m.byoCost);
    return { managed: m.managed, byo: byoCost > 0 ? byoCredits(byoCost) : 0 };
  }

  async balance(tenantId: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      await this.ensure(tx, tenantId);
      const [b] = await tx.select().from(assistantBalances).where(eq(assistantBalances.tenantId, tenantId));
      const m = await this.monthSpend(tx, tenantId);
      return { balanceCredits: b.balanceCredits, monthSpentCredits: m.managed, monthByoCredits: m.byo };
    });
  }

  /** Can this ISP spend on AI right now? BYO keys skip the balance, never the ISP's own cap. */
  async block(tx: Tx, tenantId: string, keyMode: 'managed' | 'byo', monthlyCap: number | null): Promise<SpendBlock> {
    if (keyMode === 'byo') return monthlyCap != null && (await this.monthSpend(tx, tenantId)).byo >= monthlyCap ? 'monthly_cap' : null;
    await this.ensure(tx, tenantId);
    const [b] = await tx.select({ balance: assistantBalances.balanceCredits }).from(assistantBalances).where(eq(assistantBalances.tenantId, tenantId));
    if ((b?.balance ?? 0) <= 0) return 'no_credits';
    if (monthlyCap != null && (await this.monthSpend(tx, tenantId)).managed >= monthlyCap) return 'monthly_cap';
    return null;
  }

  /**
   * Records one model call and debits the balance (managed only). The balance may dip below
   * zero by one call: the next call is refused, never the one already answered.
   */
  async charge(tenantId: string, conversationId: string | null, model: string, usage: TokenUsage, keyMode: 'managed' | 'byo'): Promise<number> {
    const cost = costMicroUsd(model, usage);
    const credits = keyMode === 'managed' ? creditsFor(cost, env.ASSISTANT_KES_PER_USD, env.ASSISTANT_MARKUP) : 0;
    /** What counts towards the conversation cap, whoever pays. */
    const metered = keyMode === 'managed' ? credits : byoCredits(cost);
    const after = await this.db.withTenant(tenantId, async (tx) => {
      await this.ensure(tx, tenantId);
      const [b] = await tx
        .update(assistantBalances)
        .set({ balanceCredits: sql`${assistantBalances.balanceCredits} - ${credits}` })
        .where(eq(assistantBalances.tenantId, tenantId))
        .returning();
      await tx.insert(assistantLedger).values({
        tenantId,
        reason: 'usage',
        credits: -credits,
        balanceAfter: b.balanceCredits,
        conversationId,
        model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        costMicroUsd: cost,
      });
      if (conversationId) {
        await tx
          .update(assistantConversations)
          .set({ creditsUsed: sql`${assistantConversations.creditsUsed} + ${metered}` })
          .where(eq(assistantConversations.id, conversationId));
      }
      return b;
    });
    if (keyMode === 'managed' && after.balanceCredits < LOW_BALANCE_CREDITS) await this.lowBalanceAlert(tenantId, after.balanceCredits, after.lowAlertSentAt);
    return metered;
  }

  /** Platform owner adds (or claws back) credits; every change is in the ledger. */
  async adjust(tenantId: string, credits: number, reason: AssistantLedgerReason, by: string | null, note?: string, within?: Tx) {
    if (!Number.isInteger(credits) || credits === 0) throw badRequest('INVALID_CREDITS', 'Credits must be a non-zero whole number');
    const change = async (tx: Tx) => {
      await this.ensure(tx, tenantId);
      const [b] = await tx
        .update(assistantBalances)
        .set({
          balanceCredits: sql`${assistantBalances.balanceCredits} + ${credits}`,
          lowAlertSentAt: credits > 0 ? null : sql`${assistantBalances.lowAlertSentAt}`,
        })
        .where(eq(assistantBalances.tenantId, tenantId))
        .returning();
      await tx.insert(assistantLedger).values({ tenantId, reason, credits, balanceAfter: b.balanceCredits, note: note ?? null, createdById: by });
      return { balanceCredits: b.balanceCredits };
    };
    return within ? change(within) : this.db.withTenant(tenantId, change);
  }

  ledger(tenantId: string, limit = 50) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.select().from(assistantLedger).where(sql`${assistantLedger.reason} <> 'usage'`).orderBy(desc(assistantLedger.createdAt)).limit(limit),
    );
  }

  /** Platform console (§9.4): AI spend and balance per ISP this month. */
  platformSummary() {
    return this.db.asSystem(async (tx) => {
      const rows = await tx.execute<{ tenant_id: string; name: string; balance: number; spent: number; cost_micro: string; conversations: number; enabled: boolean | null; tier: string | null }>(sql`
        select t.id as tenant_id, t.name, coalesce(b.balance_credits, 0)::int as balance,
               coalesce(u.spent, 0)::int as spent, coalesce(u.cost_micro, 0)::text as cost_micro,
               coalesce(c.n, 0)::int as conversations, s.enabled, s.tier
        from tenants t
        left join assistant_balances b on b.tenant_id = t.id
        left join assistant_settings s on s.tenant_id = t.id
        left join (
          select tenant_id, -sum(credits) as spent, sum(cost_micro_usd) as cost_micro
          from assistant_ledger where reason = 'usage' and created_at >= ${MONTH_START} group by tenant_id
        ) u on u.tenant_id = t.id
        left join (
          select tenant_id, count(*) as n from assistant_conversations where created_at >= ${MONTH_START} group by tenant_id
        ) c on c.tenant_id = t.id
        where b.tenant_id is not null or s.tenant_id is not null
        order by spent desc nulls last, t.name`);
      return rows.rows.map((r) => ({
        tenantId: r.tenant_id,
        name: r.name,
        enabled: !!r.enabled,
        tier: r.tier ?? 'standard',
        balanceCredits: r.balance,
        monthSpentCredits: r.spent,
        monthProviderCostUsd: Number(r.cost_micro) / 1e6,
        monthConversations: r.conversations,
      }));
    });
  }

  private async lowBalanceAlert(tenantId: string, balance: number, sentAt: Date | null) {
    if (sentAt && Date.now() - sentAt.getTime() < LOW_ALERT_COOLDOWN_MS) return;
    const [t] = await this.db.asSystem(async (tx) => {
      await tx.update(assistantBalances).set({ lowAlertSentAt: new Date() }).where(eq(assistantBalances.tenantId, tenantId));
      return tx.select({ name: tenants.name, slug: tenants.slug, ownerEmail: tenants.ownerEmail }).from(tenants).where(eq(tenants.id, tenantId));
    });
    if (!t?.ownerEmail) return;
    const kes = (balance / 100).toFixed(2);
    await this.messaging
      .queueEmail(
        {
          to: t.ownerEmail,
          subject: `Assistant credits are running low (KES ${kes})`,
          text: `Your support assistant has KES ${kes} of credits left. When it reaches zero, new chats go straight to your team's inbox.\n\nTop up: ${tenantUrl(t.slug, '/admin/assistant')}`,
        },
        `assistant-low:${tenantId}:${new Date().toISOString().slice(0, 10)}`,
        { tenantId, messageClass: 'staff', brand: 'netport' },
      )
      .catch((err: Error) => this.logger.warn({ tenantId, err: err.message }, 'Low assistant credit email failed'));
  }

  /** Tier and caps for settings reads. */
  async settingsRow(tx: Tx, tenantId: string) {
    const [s] = await tx.select().from(assistantSettings).where(eq(assistantSettings.tenantId, tenantId));
    return s ?? null;
  }
}
