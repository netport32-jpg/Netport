import { Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { normalizeKePhone } from '../../common/zod.pipe';
import { DatabaseService, type Tx } from '../../database/database.service';
import {
  customers,
  messageDeliveryLogs,
  plans,
  smsInboundMessages,
  subscriptions,
  tenantBranding,
  tenants,
  type InboundSmsAction,
} from '../../database/schema';
import { portalUrlFor } from '../../tenancy/portal-url';
import { ConsentService, START_WORDS, STOP_WORDS } from '../consent.service';
import { MessagingService } from '../messaging.service';
import { dlrOutcome, readPath, type HttpSmsSpec } from './gateway-spec';
import { specFor } from './presets';
import type { GatewayRow } from './sms-gateways.service';

const BALANCE_WORDS = new Set(['BAL', 'BALANCE', 'SALIO']);
const HELP_WORDS = new Set(['HELP', 'MSAADA', 'INFO']);
/** One balance reply per customer per window, however often they ask. */
const BALANCE_WINDOW_MS = 10 * 60_000;

export function keywordOf(text: string): string {
  return (text.trim().split(/\s+/)[0] ?? '').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 20);
}

function pick(payload: Record<string, unknown>, path: string): string | null {
  const v = readPath(payload, path);
  return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
}

const nairobiDay = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });

/**
 * Subscriber replies through an ISP's gateway (§18, §7.4): STOP / START change marketing consent,
 * BAL answers with plan and expiry, HELP with how to reach support. Replies go out as transactional
 * SMS through the same route, de-duplicated so a provider retrying the webhook never double-replies.
 */
@Injectable()
export class InboundSmsService {
  private readonly logger = new Logger(InboundSmsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly consent: ConsentService,
    private readonly messaging: MessagingService,
  ) {}

  async handleInbound(gw: GatewayRow, payload: Record<string, unknown>): Promise<{ ok: true; action: InboundSmsAction }> {
    const spec: HttpSmsSpec = specFor(gw);
    if (!spec.inbound) return { ok: true, action: 'ignored' };
    const fromRaw = pick(payload, spec.inbound.from);
    const text = (pick(payload, spec.inbound.text) ?? '').slice(0, 160);
    const from = fromRaw ? normalizeKePhone(fromRaw) : null;
    if (!from) return { ok: true, action: 'ignored' };
    const keyword = keywordOf(text);

    const result = await this.db.withTenant(gw.tenantId, async (tx) => {
      const [c] = await tx
        .select({ id: customers.id, fullName: customers.fullName, accountNumber: customers.accountNumber, consent: customers.marketingConsent })
        .from(customers)
        .where(and(eq(customers.phone, from), isNull(customers.deletedAt)));
      let action: InboundSmsAction = 'ignored';
      let reply: { body: string; key: string } | null = null;
      if (!c) {
        action = 'unknown_sender';
      } else if (STOP_WORDS.has(keyword)) {
        action = 'opt_out';
        const changed = await this.consent.set(tx, gw.tenantId, c.id, false, 'sms_stop', { type: 'customer', id: c.id }, `Replied "${keyword}"`);
        const isp = await this.ispName(tx, gw.tenantId);
        if (changed) reply = { body: `${isp}: you will no longer get offers by SMS. Service messages continue. Reply START to opt back in.`, key: `optout:${c.id}:${nairobiDay()}` };
      } else if (START_WORDS.has(keyword)) {
        action = 'opt_in';
        const changed = await this.consent.set(tx, gw.tenantId, c.id, true, 'sms_start', { type: 'customer', id: c.id }, `Replied "${keyword}"`);
        const isp = await this.ispName(tx, gw.tenantId);
        if (changed) reply = { body: `${isp}: you will get our offers again. Reply STOP any time to opt out.`, key: `optin:${c.id}:${nairobiDay()}` };
      } else if (BALANCE_WORDS.has(keyword)) {
        action = 'balance';
        reply = { body: await this.balanceText(tx, gw.tenantId, c), key: `bal:${c.id}:${Math.floor(Date.now() / BALANCE_WINDOW_MS)}` };
      } else if (HELP_WORDS.has(keyword)) {
        action = 'help';
        reply = { body: await this.helpText(tx, gw.tenantId), key: `help:${c.id}:${nairobiDay()}` };
      }
      await tx.insert(smsInboundMessages).values({ tenantId: gw.tenantId, gatewayId: gw.id, fromPhone: from, customerId: c?.id ?? null, keyword: keyword || null, text, action });
      return { action, reply, customerId: c?.id ?? null };
    });

    if (result.reply && result.customerId) {
      await this.messaging
        .queueSms(from, result.reply.body, { jobId: `inbound:${result.reply.key}`, tenantId: gw.tenantId, messageClass: 'lifecycle', relatedType: 'customer', relatedId: result.customerId })
        .catch((err) => this.logger.error({ err }, 'Failed to queue inbound reply'));
    }
    return { ok: true, action: result.action };
  }

  /** Delivery report: marks the attempt delivered/failed. Unknown ids are ignored (no information leak). */
  async handleDlr(gw: GatewayRow, payload: Record<string, unknown>) {
    const spec = specFor(gw);
    if (!spec.dlr) return { ok: true };
    const id = pick(payload, spec.dlr.id);
    const status = pick(payload, spec.dlr.status);
    if (!id || !status) return { ok: true };
    const outcome = dlrOutcome(spec, status);
    await this.db.withTenant(gw.tenantId, (tx) =>
      tx
        .update(messageDeliveryLogs)
        .set({ dlrStatus: outcome === 'pending' ? status.slice(0, 30) : outcome, dlrAt: new Date() })
        .where(and(eq(messageDeliveryLogs.gatewayId, gw.id), eq(messageDeliveryLogs.providerMessageId, id.slice(0, 120)))),
    );
    return { ok: true };
  }

  /**
   * Platform inbound (NetPort's shared sender): only STOP / START, applied to every ISP where the
   * number is a customer (the subscriber can't tell which ISP a shared sender belongs to).
   */
  async handlePlatformInbound(payload: Record<string, unknown>) {
    const from = normalizeKePhone(pick(payload, 'from') ?? '');
    const keyword = keywordOf(pick(payload, 'text') ?? '');
    const granted = STOP_WORDS.has(keyword) ? false : START_WORDS.has(keyword) ? true : null;
    if (!from || granted === null) return { ok: true, changed: 0 };
    const matches = await this.db.asSystem((tx) =>
      tx.select({ id: customers.id, tenantId: customers.tenantId }).from(customers).where(and(eq(customers.phone, from), isNull(customers.deletedAt))),
    );
    let changed = 0;
    for (const m of matches) {
      const did = await this.db.withTenant(m.tenantId, (tx) =>
        this.consent.set(tx, m.tenantId, m.id, granted, granted ? 'sms_start' : 'sms_stop', { type: 'customer', id: m.id }, `Replied "${keyword}" to the shared sender`),
      );
      if (did) changed++;
    }
    return { ok: true, changed };
  }

  private async ispName(tx: Tx, tenantId: string): Promise<string> {
    const [b] = await tx.select({ appName: tenantBranding.appName }).from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId));
    if (b?.appName) return b.appName;
    const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
    return t?.name ?? 'Your ISP';
  }

  private async balanceText(tx: Tx, tenantId: string, c: { id: string; fullName: string; accountNumber: string }): Promise<string> {
    const isp = await this.ispName(tx, tenantId);
    const [s] = await tx
      .select({ status: subscriptions.status, expiresAt: subscriptions.expiresAt, plan: plans.name })
      .from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(eq(subscriptions.customerId, c.id));
    const first = c.fullName.split(/\s+/)[0] ?? '';
    if (!s?.expiresAt) return `${isp}: Hi ${first}, account ${c.accountNumber} has no active package.`;
    const when = s.expiresAt.toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const live = s.status === 'active' && s.expiresAt > new Date();
    return live ? `${isp}: Hi ${first}, ${s.plan} is active until ${when}. Account ${c.accountNumber}.` : `${isp}: Hi ${first}, ${s.plan} expired on ${when}. Pay to account ${c.accountNumber} to reconnect.`;
  }

  private async helpText(tx: Tx, tenantId: string): Promise<string> {
    const isp = await this.ispName(tx, tenantId);
    const [b] = await tx.select({ phone: tenantBranding.supportPhone }).from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId));
    const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId));
    return `${isp}: ${b?.phone ? `call ${b.phone} or ` : ''}open ${portalUrlFor(t?.slug ?? '')}. Reply BAL for your package, STOP to stop offers.`;
  }
}
