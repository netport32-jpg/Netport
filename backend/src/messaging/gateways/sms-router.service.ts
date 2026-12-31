import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { decryptSecret } from '../../common/crypto';
import { DatabaseService } from '../../database/database.service';
import {
  messageDeliveryLogs,
  tenantSettings,
  tenantSmsGateways,
  type DeliveryMessageClass,
  type GatewayHealth,
  type MessageLedgerReason,
  type SmsRouteClass,
} from '../../database/schema';
import { agreedToMarketing } from '../marketing-consent';
import { MessagingCreditsService } from '../messaging-credits.service';
import { SmsSender } from '../senders';
import { countSmsSegments } from '../sms-segments';
import { resolveSmsSender } from '../sms-resolve';
import { SmsGatewayClient } from './gateway.client';
import type { HttpSmsSpec } from './gateway-spec';
import { specFor } from './presets';
import { PlatformSmsService } from './platform-sms.service';

export interface OutboundSms {
  tenantId: string | null;
  to: string;
  message: string;
  messageClass: DeliveryMessageClass;
  /** One per logical message; failover attempts and job retries share it. */
  key?: string;
  relatedType?: string | null;
  relatedId?: string | null;
  /** NetPort pays (platform → ISP messages): platform provider, no credit debit. */
  platformPaid?: boolean;
  /** Platform sender override (platform messages only). */
  senderId?: string | null;
}

export interface SmsResult {
  sent: boolean;
  segments: number;
  /** Gateway name or the platform provider. */
  via: string | null;
  providerMessageId?: string;
  reason?: 'insufficient_credits' | 'delivery_failed' | 'duplicate' | 'no_consent';
  /** True when the message key was already sent earlier (nothing sent now). */
  duplicate?: boolean;
}

interface RouteGateway {
  id: string;
  name: string;
  provider: string;
  spec: HttpSmsSpec;
  config: Record<string, string>;
  secrets: Record<string, string>;
  senderId: string | null;
  classes: SmsRouteClass[];
  health: GatewayHealth | null;
}

interface TenantRoute {
  gateways: RouteGateway[];
  platformFallback: boolean;
  tenantSender: string | null;
  loadedAt: number;
}

const ROUTE_TTL_MS = 30_000;
/** After this many failures in a row a gateway rests (unless nothing else is left). */
const FAILURES_BEFORE_COOLDOWN = 3;
const COOLDOWN_MS = 5 * 60_000;

const LEDGER_REASON: Partial<Record<DeliveryMessageClass, MessageLedgerReason>> = {
  otp: 'otp',
  password_reset: 'password_reset',
  broadcast: 'broadcast',
  marketing: 'marketing',
};

/** Delivery class → routing class (§18): OTP-like, promotional, everything else. */
export function routeClassOf(c: DeliveryMessageClass): SmsRouteClass {
  if (c === 'otp' || c === 'password_reset') return 'otp';
  if (c === 'marketing') return 'marketing';
  return 'transactional';
}

/**
 * Sends every SMS (§18): the ISP's own gateways for this message class in priority order,
 * failing over on error or timeout, then NetPort's provider when allowed (debiting message
 * credits only there). Each logical message has one key; a key already sent is never sent again,
 * so queue retries and racing workers cannot double-send.
 */
@Injectable()
export class SmsRouter {
  private readonly logger = new Logger(SmsRouter.name);
  private readonly routes = new Map<string, TenantRoute>();

  constructor(
    private readonly db: DatabaseService,
    private readonly credits: MessagingCreditsService,
    private readonly platform: SmsSender,
    private readonly client: SmsGatewayClient,
    private readonly platformSms: PlatformSmsService,
  ) {}

  /** Drop the cached route after a gateway or setting changes (other processes refresh within 30 s). */
  invalidate(tenantId: string) {
    this.routes.delete(tenantId);
  }

  /** Whether NetPort's provider (and so message credits) would carry this class first. */
  async platformCarries(tenantId: string, messageClass: DeliveryMessageClass): Promise<boolean> {
    const route = await this.route(tenantId);
    return !route.gateways.some((g) => g.classes.includes(routeClassOf(messageClass)));
  }

  /** Whether a gateway carrying this class receives replies (so "reply STOP" works). */
  async hasInbound(tenantId: string, cls: SmsRouteClass = 'marketing'): Promise<boolean> {
    const route = await this.route(tenantId);
    return route.gateways.some((g) => g.classes.includes(cls) && !!g.spec.inbound);
  }

  async send(msg: OutboundSms): Promise<SmsResult> {
    const key = msg.key ?? randomUUID();
    const segments = countSmsSegments(msg.message);
    if (msg.tenantId && (await this.alreadySent(msg.tenantId, key))) return { sent: true, segments, via: null, duplicate: true, reason: 'duplicate' };
    // Asked again at the last moment: a promotion may have waited in the queue while the customer opted out.
    if (msg.messageClass === 'marketing') {
      const { tenantId, to } = msg;
      const agreed = !!tenantId && (await this.db.withTenant(tenantId, (tx) => agreedToMarketing(tx, tenantId, { phone: to })));
      if (!agreed) return { sent: false, segments, via: null, reason: 'no_consent' };
    }

    const route = msg.tenantId && !msg.platformPaid ? await this.route(msg.tenantId) : null;
    const cls = routeClassOf(msg.messageClass);
    const candidates = this.order((route?.gateways ?? []).filter((g) => g.classes.includes(cls)));
    let attempt = 0;
    for (const gw of candidates) {
      attempt++;
      const r = await this.client.send(gw.spec, {
        to: msg.to,
        message: msg.message,
        sender: gw.senderId ?? route?.tenantSender ?? null,
        ref: key,
        config: gw.config,
        secrets: gw.secrets,
      });
      await this.credits.logDelivery({
        tenantId: msg.tenantId,
        channel: 'sms',
        messageClass: msg.messageClass,
        to: msg.to,
        segments,
        status: r.ok ? 'sent' : 'failed',
        provider: gw.provider,
        providerMessageId: r.providerMessageId,
        error: r.ok ? null : r.reason,
        relatedType: msg.relatedType,
        relatedId: msg.relatedId,
        gatewayId: gw.id,
        messageKey: key,
        attempt,
      });
      void this.recordHealth(msg.tenantId!, gw, r.ok, r.latencyMs, r.reason);
      if (r.ok) return { sent: true, segments, via: gw.name, providerMessageId: r.providerMessageId ?? undefined };
      this.logger.warn({ tenantId: msg.tenantId, gateway: gw.id, reason: r.reason, ambiguous: r.ambiguous }, 'SMS gateway attempt failed');
    }

    const usePlatform = !route || route.platformFallback || candidates.length === 0;
    if (!usePlatform) return { sent: false, segments, via: null, reason: 'delivery_failed' };
    return this.viaPlatform(msg, key, segments, attempt + 1, route?.tenantSender ?? null);
  }

  private async viaPlatform(msg: OutboundSms, key: string, segments: number, attempt: number, tenantSender: string | null): Promise<SmsResult> {
    const base = {
      tenantId: msg.tenantId,
      channel: 'sms' as const,
      messageClass: msg.messageClass,
      to: msg.to,
      segments,
      provider: this.platform.name,
      relatedType: msg.relatedType,
      relatedId: msg.relatedId,
      messageKey: key,
      attempt,
    };
    let ledgerId: string | null = null;
    if (msg.tenantId && !msg.platformPaid && this.credits.isBillableClass(msg.messageClass)) {
      const reserved = await this.credits.reserve(msg.tenantId, segments, {
        reason: LEDGER_REASON[msg.messageClass] ?? 'lifecycle',
        messageClass: msg.messageClass,
        failMode: 'soft',
        relatedType: msg.relatedType,
        relatedId: msg.relatedId,
      });
      if (!reserved.ok) {
        await this.credits.logDelivery({ ...base, status: 'skipped_unpaid' });
        return { sent: false, segments, via: null, reason: 'insufficient_credits' };
      }
      ledgerId = reserved.billed ? reserved.ledgerId : null;
    }
    const sender = msg.tenantId ? resolveSmsSender(tenantSender) : (msg.senderId ?? resolveSmsSender(null));
    // NetPort's providers in order (Texin, TalkSasa, ...), then the environment provider; every attempt is logged.
    const won = await this.platformSms.send({ to: msg.to, message: msg.message, senderId: sender, ref: key }, (a, n) =>
      this.credits.logDelivery({
        ...base,
        provider: a.provider,
        attempt: attempt + n - 1,
        status: a.ok ? 'sent' : 'failed',
        providerMessageId: a.providerMessageId ?? undefined,
        error: a.error,
        ledgerId,
        costKes: a.ok && a.costKes != null ? a.costKes * segments : null,
      }),
    );
    if (won) return { sent: true, segments, via: won.provider, providerMessageId: won.providerMessageId ?? undefined };
    if (ledgerId && msg.tenantId) await this.credits.refund(msg.tenantId, segments, { note: 'Refund after SMS delivery failure', relatedType: msg.relatedType ?? undefined, relatedId: msg.relatedId ?? undefined });
    return { sent: false, segments, via: null, reason: 'delivery_failed' };
  }

  /** Healthy gateways first (in priority order); resting ones only as a last resort. */
  private order(gws: RouteGateway[]): RouteGateway[] {
    const now = Date.now();
    const resting = (g: RouteGateway) => !!g.health?.cooldownUntil && Date.parse(g.health.cooldownUntil) > now;
    return [...gws.filter((g) => !resting(g)), ...gws.filter(resting)];
  }

  private async alreadySent(tenantId: string, key: string): Promise<boolean> {
    const [row] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ id: messageDeliveryLogs.id })
        .from(messageDeliveryLogs)
        .where(and(eq(messageDeliveryLogs.tenantId, tenantId), eq(messageDeliveryLogs.messageKey, key), eq(messageDeliveryLogs.status, 'sent')))
        .limit(1),
    );
    return !!row;
  }

  /** Writes only when something changes (first failure, cooldown, recovery): no write per SMS. */
  private async recordHealth(tenantId: string, gw: RouteGateway, ok: boolean, latencyMs: number, error: string | null) {
    const prev = gw.health;
    if (ok && prev?.ok && !prev.consecutiveFailures) return;
    const failures = ok ? 0 : (prev?.consecutiveFailures ?? 0) + 1;
    const health: GatewayHealth = {
      ok,
      at: new Date().toISOString(),
      latencyMs,
      error: ok ? null : error,
      consecutiveFailures: failures,
      cooldownUntil: failures >= FAILURES_BEFORE_COOLDOWN ? new Date(Date.now() + COOLDOWN_MS).toISOString() : null,
    };
    gw.health = health;
    try {
      await this.db.withTenant(tenantId, (tx) => tx.update(tenantSmsGateways).set({ lastHealth: health }).where(eq(tenantSmsGateways.id, gw.id)));
    } catch (err) {
      this.logger.error({ err, gateway: gw.id }, 'Failed to record gateway health');
    }
  }

  private async route(tenantId: string): Promise<TenantRoute> {
    const cached = this.routes.get(tenantId);
    if (cached && Date.now() - cached.loadedAt < ROUTE_TTL_MS) return cached;
    const { rows, settings } = await this.db.withTenant(tenantId, async (tx) => ({
      rows: await tx
        .select()
        .from(tenantSmsGateways)
        .where(and(eq(tenantSmsGateways.tenantId, tenantId), eq(tenantSmsGateways.isActive, true)))
        .orderBy(asc(tenantSmsGateways.priority), asc(tenantSmsGateways.createdAt)),
      settings: (
        await tx
          .select({ sender: tenantSettings.smsSenderId, fallback: tenantSettings.smsPlatformFallback })
          .from(tenantSettings)
          .where(eq(tenantSettings.tenantId, tenantId))
      )[0],
    }));
    const gateways: RouteGateway[] = [];
    for (const r of rows) {
      if (!r.verifiedAt) continue;
      try {
        gateways.push({
          id: r.id,
          name: r.name,
          provider: r.provider,
          spec: specFor(r),
          config: r.config,
          secrets: r.secretsEnc ? (JSON.parse(decryptSecret(r.secretsEnc, tenantId)) as Record<string, string>) : {},
          senderId: r.senderId,
          classes: r.classes,
          health: r.lastHealth,
        });
      } catch (err) {
        this.logger.error({ err, gateway: r.id }, 'SMS gateway unusable (config or key); skipped');
      }
    }
    const route: TenantRoute = { gateways, platformFallback: settings?.fallback ?? true, tenantSender: settings?.sender ?? null, loadedAt: Date.now() };
    this.routes.set(tenantId, route);
    return route;
  }
}
