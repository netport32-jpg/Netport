import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  nasDevices,
  payments,
  plans,
  portalSessions,
  portalThemeAssignments,
  portalThemes,
  serviceAccounts,
  subscriptions,
  tenants,
  type PortalSessionStatus,
} from '../database/schema';
import { runForTenant } from '../common/context';
import { hashToken, randomToken, decryptSecret } from '../common/crypto';
import { forbidden, notFound, unprocessable } from '../common/errors';
import type { SubscriberPrincipal } from '../common/principal';
import { BillingService } from '../billing/billing.service';
import { PackageCatalogService } from '../plans/package-catalog.service';
import { toPublicPlanDto } from '../plans/plan.dto';
import { PaymentsService, phoneNotConfirmed } from '../payments/payments.service';
import { PaymentRoutingService, stkAccountOf } from '../payments/payment-routing.service';
import { CredentialsService } from '../network/credentials/credentials.service';
import { OtpService, otpInvalid, steadyAnswer } from '../auth/otp.service';
import { ConsentService } from '../messaging/consent.service';
import { IncidentsService } from '../incidents/incidents.service';
import { MessagingService } from '../messaging/messaging.service';
import { TenantSettingsService } from '../tenancy/tenant-settings.service';
import { DevicesService, toDeviceDto, type BindResult } from './devices.service';
import { DeviceSessionsService } from './device-sessions.service';
import { DEFAULT_PORTAL_THEME, withAllBlocks, type PortalTheme } from './portal-theme';
import type { NasNetworkConfig } from '../network/network-config';
import { chapResponse } from './chap';
import { AccessVouchersService } from '../resale/access-vouchers.service';

const SESSION_TTL_MS = 30 * 60_000;
const CLAIM_TTL_MS = 15 * 60_000;
const SUSPENDED = new Set(['suspended', 'purge_scheduled', 'cancelled']);

export interface ChapParams {
  chapId?: string;
  chapChallenge?: string;
}

/** "254712345678" → "07•• ••• 678": enough for the owner to recognise, useless to anyone else. */
export const maskPhone = (phone: string) => `0${phone.slice(3, 4)}•• ••• ${phone.slice(-3)}`;

/**
 * How the portal logs a device in: MAC as username and password (the router's MAC-auth form),
 * hashed with the router's CHAP challenge when it sent one. The account password never reaches
 * the browser; MAC login grants nothing that MAC auth itself would not.
 */
export function deviceLogin(mac: string, chap: ChapParams): { username: string; password: string; chap: boolean } {
  if (chap.chapId && chap.chapChallenge) return { username: mac, password: chapResponse(chap.chapId, mac, chap.chapChallenge), chap: true };
  return { username: mac, password: mac, chap: false };
}

type NasRow = { config: NasNetworkConfig | null; id: string; tenantId: string; siteId: string | null; tenantName: string };

/**
 * Captive-portal backend (MASTER_PLAN §5.1, §5.3, §5.6). Public: every call is scoped by the
 * router it came through, which fixes the ISP; nothing here trusts the browser for identity
 * except a payment the phone owner approved or an SMS code they received.
 */
@Injectable()
export class PortalService {
  private readonly logger = new Logger(PortalService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly catalog: PackageCatalogService,
    private readonly credentials: CredentialsService,
    private readonly devices: DevicesService,
    private readonly payments: PaymentsService,
    private readonly routing: PaymentRoutingService,
    private readonly billing: BillingService,
    private readonly otp: OtpService,
    private readonly messaging: MessagingService,
    private readonly settings: TenantSettingsService,
    private readonly deviceSessions: DeviceSessionsService,
    private readonly vouchers: AccessVouchersService,
    private readonly consent: ConsentService,
    private readonly incidents: IncidentsService,
  ) {}

  private async nas(nasId: string): Promise<NasRow> {
    const row = await this.db.asSystem(async (tx) => {
      const [r] = await tx
        .select({ config: nasDevices.networkConfig, id: nasDevices.id, tenantId: nasDevices.tenantId, siteId: nasDevices.siteId, tenantName: tenants.name, tenantStatus: tenants.status })
        .from(nasDevices)
        .innerJoin(tenants, eq(tenants.id, nasDevices.tenantId))
        .where(eq(nasDevices.id, nasId));
      return r;
    });
    if (!row) throw notFound('Wi-Fi network', 'NAS_NOT_FOUND');
    if (SUSPENDED.has(row.tenantStatus)) throw forbidden('This Wi-Fi provider has paused service. Please contact them.', 'TENANT_SUSPENDED');
    return row;
  }

  /** Router's own theme, else its site's, else the ISP default, else the built-in Clean. */
  async themeFor(tx: Tx, nas: { id: string; siteId: string | null }): Promise<PortalTheme> {
    const targets = [nas.id, ...(nas.siteId ? [nas.siteId] : [])];
    const assigned = await tx
      .select({ scope: portalThemeAssignments.scope, theme: portalThemes.theme })
      .from(portalThemeAssignments)
      .innerJoin(portalThemes, eq(portalThemes.id, portalThemeAssignments.themeId))
      .where(inArray(portalThemeAssignments.targetId, targets));
    const pick = assigned.find((a) => a.scope === 'nas') ?? assigned.find((a) => a.scope === 'site');
    if (pick) return withAllBlocks(pick.theme);
    const [def] = await tx.select({ theme: portalThemes.theme }).from(portalThemes).where(eq(portalThemes.isDefault, true));
    return def ? withAllBlocks(def.theme) : DEFAULT_PORTAL_THEME;
  }

  /** Everything the portal page needs in one round trip. */
  async config(nasId: string, mac: string | null) {
    const nas = await this.nas(nasId);
    const branding = await this.settings.branding(nas.tenantId);
    return this.db.withTenant(nas.tenantId, async (tx) => {
      const device = mac ? await this.devices.findByMac(tx, mac) : null;
      const customerId = device?.device.customerId ?? null;
      const [entries, theme, route] = [
        (await this.catalog.visibleFor(tx, { channel: 'portal', nasId, customerId })).filter((e) => e.plan.kind === 'hotspot'),
        await this.themeFor(tx, nas),
        await this.routing.resolve(tx, nas.tenantId, { nasId }),
      ];
      let known: { status: 'active' | 'expired'; planName: string | null; expiresAt: string | null; phoneHint: string } | null = null;
      if (device) {
        const [row] = await tx
          .select({ phone: customers.phone, status: subscriptions.status, expiresAt: subscriptions.expiresAt, planName: plans.name })
          .from(customers)
          .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
          .leftJoin(plans, eq(plans.id, subscriptions.planId))
          .where(eq(customers.id, device.device.customerId));
        if (row) {
          const live = row.status === 'active' && !!row.expiresAt && row.expiresAt > new Date();
          known = { status: live ? 'active' : 'expired', planName: row.planName, expiresAt: row.expiresAt?.toISOString() ?? null, phoneHint: maskPhone(row.phone) };
        }
      }
      return {
        isp: { name: branding.appName || nas.tenantName, logoUrl: branding.logoUrl || null, supportPhone: branding.supportPhone || null, whatsappNumber: branding.whatsappNumber || null },
        theme,
        packages: entries.map((e) => ({ ...toPublicPlanDto(e.plan), isCurrent: e.availability === 'renew' })),
        device: known,
        /** Name the router's login page answers to, if it is not a local one: the only other place credentials may go. */
        loginHost: nas.config?.hotspot?.dnsName ?? null,
        payments: { stk: route.account?.collectionMode === 'stk_live' },
        /** Outage on this router: the portal shows it above the packages (§8.2 step 2). */
        notice: await this.incidents.noticeForNas(tx, nasId),
      };
    });
  }

  /**
   * Buy a package: phone → customer (created on first purchase) → hotspot account → STK push.
   * Idempotent per `idempotencyKey` (one per page load): a retry never sends a second prompt.
   */
  async purchase(nasId: string, input: { phone: string; planId: string; mac: string | null; ip: string | null; idempotencyKey: string; voucherCode?: string; marketingConsent?: boolean; verifiedToken?: string }) {
    const nas = await this.nas(nasId);
    const { customer, verified } = await this.db.withTenant(nas.tenantId, async (tx) => {
      // Refuse before creating anything: a portal visitor must not leave accounts behind when
      // this router cannot take payment, or for a package the portal does not sell (the `portal`
      // channel also feeds the ISP's website, which lists PPPoE plans too).
      stkAccountOf(await this.routing.resolve(tx, nas.tenantId, { nasId }));
      const [plan] = await tx.select({ kind: plans.kind }).from(plans).where(and(eq(plans.id, input.planId), isNull(plans.deletedAt)));
      if (plan?.kind !== 'hotspot') throw forbidden('This package is not available on your account.', 'PACKAGE_NOT_AVAILABLE');
      let [c] = await tx.select().from(customers).where(and(eq(customers.phone, input.phone), isNull(customers.deletedAt)));
      if (!c) {
        const accountNumber = await this.billing.nextAccountNumber(tx, nas.tenantId);
        [c] = await tx
          .insert(customers)
          .values({ tenantId: nas.tenantId, accountNumber, phone: input.phone, fullName: `Wi-Fi ${maskPhone(input.phone).replace(/•/g, 'x')}`, status: 'pending', tags: ['hotspot'] })
          .onConflictDoNothing()
          .returning();
        // Lost a race with a parallel first purchase from the same phone.
        if (!c) [c] = await tx.select().from(customers).where(eq(customers.phone, input.phone));
      }
      const verified = !!input.verifiedToken && (await this.provesPhone(tx, input.verifiedToken, nasId, c.id));
      // A stranger may type any number. Someone on a home package must not find it replaced, or
      // their open invoice swapped, by a Wi-Fi purchase they did not start.
      if (!verified) {
        const [other] = await tx
          .select({ kind: plans.kind })
          .from(subscriptions)
          .innerJoin(plans, eq(plans.id, subscriptions.planId))
          .where(and(eq(subscriptions.customerId, c.id), ne(plans.kind, 'hotspot')))
          .limit(1);
        if (other) {
          await this.credentials.ensureAccount(tx, nas.tenantId, { type: 'hotspot', customerId: c.id, nasId, active: c.status === 'active' });
          return { customer: null, verified };
        }
      }
      if (c.status === 'suspended') throw forbidden('This account is suspended. Please contact your provider.', 'ACCOUNT_SUSPENDED');
      // Only an explicit tick opts in; leaving it unticked never withdraws consent given elsewhere.
      if (input.marketingConsent) await this.consent.set(tx, nas.tenantId, c.id, true, 'portal', { type: 'customer', id: c.id }, 'Ticked on the Wi-Fi portal');
      await this.credentials.ensureAccount(tx, nas.tenantId, { type: 'hotspot', customerId: c.id, nasId, active: c.status === 'active' });
      return { customer: c, verified };
    });
    if (!customer) throw phoneNotConfirmed();

    const principal: SubscriberPrincipal = {
      type: 'subscriber',
      id: customer.id,
      sessionId: 'portal',
      tenantId: nas.tenantId,
      name: customer.fullName,
      accountNumber: customer.accountNumber,
      mustChangePassword: false,
      tenantStatus: 'active',
    };
    const payment = await runForTenant(nas.tenantId, () =>
      this.payments.initiate(principal, { idempotencyKey: `portal:${input.idempotencyKey}`, planId: input.planId, nasId, phone: input.phone, voucherCode: input.voucherCode }, { channel: 'portal', phoneVerified: verified }),
    );

    const token = randomToken(32);
    await this.db.withTenant(nas.tenantId, (tx) =>
      tx
        .insert(portalSessions)
        .values({ tenantId: nas.tenantId, tokenHash: hashToken(token), nasId, mac: input.mac, ip: input.ip, customerId: customer.id, planId: input.planId, paymentId: payment.id, expiresAt: new Date(Date.now() + SESSION_TTL_MS) })
        // Same payment (retried request): hand out a fresh token; the old one stops working.
        .onConflictDoUpdate({ target: portalSessions.paymentId, targetWhere: sql`payment_id is not null`, set: { tokenHash: hashToken(token), mac: input.mac, ip: input.ip } }),
    );
    return { token, paymentStatus: payment.status, customerMessage: payment.customerMessage ?? null };
  }

  /** True when `token` came from a code sent to this customer's phone, on this router, moments ago. */
  private async provesPhone(tx: Tx, token: string, nasId: string, customerId: string): Promise<boolean> {
    const [s] = await tx
      .select({ id: portalSessions.id })
      .from(portalSessions)
      .where(
        and(
          eq(portalSessions.tokenHash, hashToken(token)),
          eq(portalSessions.nasId, nasId),
          eq(portalSessions.customerId, customerId),
          eq(portalSessions.status, 'verified'),
          gt(portalSessions.expiresAt, new Date()),
        ),
      );
    return !!s;
  }

  /** Session by token (tenant unknown until found). */
  private async session(token: string) {
    const s = await this.db.asSystem(async (tx) => {
      const [row] = await tx.select().from(portalSessions).where(eq(portalSessions.tokenHash, hashToken(token)));
      return row;
    });
    if (!s) throw notFound('Session', 'PORTAL_SESSION_NOT_FOUND');
    return s;
  }

  /**
   * Poll after paying. On success, binds this device to the account (the payment is the proof
   * of the phone) and returns how to log it in. Safe to call repeatedly.
   */
  async status(token: string, chap: ChapParams) {
    const s = await this.session(token);
    return this.db.withTenant(s.tenantId, async (tx) => {
      let status: PortalSessionStatus = s.status;
      if (status === 'awaiting_payment' && s.paymentId) {
        const [p] = await tx.select({ status: payments.status, duplicateOfId: payments.duplicateOfId }).from(payments).where(eq(payments.id, s.paymentId));
        // The same money was credited to this customer under another record of the payment.
        const [first] = p?.status === 'duplicate' && p.duplicateOfId
          ? await tx.select({ customerId: payments.customerId, status: payments.status }).from(payments).where(eq(payments.id, p.duplicateOfId))
          : [];
        if (p?.status === 'success' || (first?.status === 'success' && first.customerId === s.customerId)) status = 'paid';
        else if (p && ['failed', 'cancelled', 'expired', 'reversed'].includes(p.status)) status = 'failed';
        else if (s.expiresAt < new Date()) status = 'expired';
      }
      let binding = s.binding as BindResult | 'no_mac' | null;
      if ((status === 'paid' || status === 'verified') && !binding) {
        binding = await this.bindSessionDevice(tx, s);
        if (s.status === 'awaiting_payment') await this.sendWelcome(tx, s.tenantId, s.customerId);
      }
      if (status !== s.status || binding !== s.binding) {
        await tx.update(portalSessions).set({ status, binding }).where(eq(portalSessions.id, s.id));
      }
      return this.sessionView(tx, { ...s, status, binding }, chap);
    });
  }

  private async bindSessionDevice(tx: Tx, s: typeof portalSessions.$inferSelect): Promise<BindResult | 'no_mac'> {
    if (!s.mac) return 'no_mac';
    const [account] = await tx
      .select({ id: serviceAccounts.id })
      .from(serviceAccounts)
      .where(and(eq(serviceAccounts.customerId, s.customerId), eq(serviceAccounts.type, 'hotspot')));
    if (!account) return 'no_mac';
    return this.devices.bind(tx, {
      tenantId: s.tenantId,
      serviceAccountId: account.id,
      customerId: s.customerId,
      mac: s.mac,
      nasId: s.nasId,
      ip: s.ip,
      limit: await this.devices.limitFor(tx, s.customerId),
    });
  }

  private async sessionView(tx: Tx, s: typeof portalSessions.$inferSelect, chap: ChapParams) {
    const ok = s.status === 'paid' || s.status === 'verified';
    const bound = s.binding === 'bound' || s.binding === 'already' || s.binding === 'moved';
    const [sub] = ok ? await tx.select({ status: subscriptions.status, expiresAt: subscriptions.expiresAt }).from(subscriptions).where(eq(subscriptions.customerId, s.customerId)) : [];
    const active = !!sub && sub.status === 'active' && !!sub.expiresAt && sub.expiresAt > new Date();
    return {
      status: s.status,
      active,
      expiresAt: sub?.expiresAt?.toISOString() ?? null,
      binding: s.binding,
      // Over the device limit: the owner picks one to remove (masked MACs, their own labels).
      devices: ok && s.binding === 'limit' ? (await this.devices.list(tx, s.customerId)).map((d) => toDeviceDto(d, true)) : undefined,
      login: ok && active && bound && s.mac ? deviceLogin(s.mac, chap) : null,
    };
  }

  /** Remove one of the account's devices from the portal (paid or verified sessions only), then bind this one. */
  async removeDevice(token: string, deviceId: string, chap: ChapParams) {
    const s = await this.session(token);
    if ((s.status !== 'paid' && s.status !== 'verified') || s.expiresAt < new Date()) throw forbidden('Confirm your phone first.', 'PORTAL_NOT_VERIFIED');
    const { view, removedMac } = await this.db.withTenant(s.tenantId, async (tx) => {
      const gone = await this.devices.remove(tx, s.customerId, deviceId);
      const binding = await this.bindSessionDevice(tx, s);
      await tx.update(portalSessions).set({ binding }).where(eq(portalSessions.id, s.id));
      return { view: await this.sessionView(tx, { ...s, binding }, chap), removedMac: gone.mac };
    });
    // After commit: the removed phone loses its live session now, not at the next re-auth.
    await this.deviceSessions.kick(s.tenantId, removedMac);
    return view;
  }

  /**
   * "Already paid?" / new phone MAC: send a code to the phone. The answer is the same whether or
   * not the number is a customer (no account enumeration from a public page).
   */
  async claimStart(nasId: string, phone: string) {
    const nas = await this.nas(nasId);
    const deliver = await this.db.withTenant(nas.tenantId, async (tx) => {
      const [c] = await tx
        .select({ id: customers.id })
        .from(customers)
        .innerJoin(serviceAccounts, and(eq(serviceAccounts.customerId, customers.id), eq(serviceAccounts.type, 'hotspot')))
        .where(and(eq(customers.phone, phone), isNull(customers.deletedAt)))
        .limit(1);
      if (!c) return null;
      return this.otp.issue(tx, { tenantId: nas.tenantId, customerId: c.id, channel: 'sms', destination: phone }, (code, minutes) => ({
        text: `${code} is your ${nas.tenantName} Wi-Fi code. It expires in ${minutes} min. Never share it.`,
        subject: `${nas.tenantName} Wi-Fi code`,
      }));
    });
    await steadyAnswer(deliver?.());
    return { sent: true };
  }

  async claimVerify(nasId: string, input: { phone: string; code: string; mac: string | null; ip: string | null }, chap: ChapParams) {
    const nas = await this.nas(nasId);
    const token = randomToken(32);
    const result = await this.db.withTenant(nas.tenantId, async (tx) => {
      const [c] = await tx
        .select({ id: customers.id })
        .from(customers)
        .innerJoin(serviceAccounts, and(eq(serviceAccounts.customerId, customers.id), eq(serviceAccounts.type, 'hotspot')))
        .where(and(eq(customers.phone, input.phone), isNull(customers.deletedAt)))
        .limit(1);
      if (!c || !(await this.otp.consume(tx, c.id, input.code))) return null;
      const [s] = await tx
        .insert(portalSessions)
        .values({ tenantId: nas.tenantId, tokenHash: hashToken(token), nasId, mac: input.mac, ip: input.ip, customerId: c.id, status: 'verified', expiresAt: new Date(Date.now() + CLAIM_TTL_MS) })
        .returning();
      const binding = await this.bindSessionDevice(tx, s);
      await tx.update(portalSessions).set({ binding }).where(eq(portalSessions.id, s.id));
      return this.sessionView(tx, { ...s, binding }, chap);
    });
    if (!result) throw otpInvalid();
    return { token, ...result };
  }

  /** A device already bound with a live package, shown the portal anyway: log it straight in. */
  async connect(nasId: string, mac: string, chap: ChapParams) {
    const nas = await this.nas(nasId);
    return this.db.withTenant(nas.tenantId, async (tx) => {
      const device = await this.devices.findByMac(tx, mac);
      if (!device) throw notFound('Device', 'DEVICE_NOT_FOUND');
      const [sub] = await tx.select({ status: subscriptions.status, expiresAt: subscriptions.expiresAt }).from(subscriptions).where(eq(subscriptions.customerId, device.device.customerId));
      if (!(sub?.status === 'active' && sub.expiresAt && sub.expiresAt > new Date())) throw forbidden('Your package has ended. Pick a package to continue.', 'PACKAGE_EXPIRED');
      return { login: deviceLogin(mac, chap) };
    });
  }

  /**
   * "Have a voucher?" (§5.5): checks the code (and PIN), starts the package, binds this device
   * and returns the router login. Wrong codes are recorded before the error is raised so the
   * lockout counts them.
   */
  async redeemVoucher(nasId: string, b: { code: string; pin?: string; mac: string; ip: string | null }, chap: ChapParams) {
    const nas = await this.nas(nasId);
    const r = await this.db.withTenant(nas.tenantId, (tx) => this.vouchers.redeemOnPortal(tx, { tenantId: nas.tenantId, nasId: nas.id, mac: b.mac, ip: b.ip, code: b.code, pin: b.pin }));
    if (!r.ok) throw unprocessable(r.code, r.message);
    const login =
      chap.chapId && chap.chapChallenge
        ? { username: r.username, password: chapResponse(chap.chapId, r.password, chap.chapChallenge), chap: true }
        : { username: r.username, password: r.password, chap: false };
    return { login, planName: r.planName, expiresAt: r.expiresAt };
  }

  /** First successful purchase: the Wi-Fi login once by SMS, for other devices and the app (§5.1 step 4). */
  private async sendWelcome(tx: Tx, tenantId: string, customerId: string) {
    const [row] = await tx
      .select({ phone: customers.phone, username: serviceAccounts.username, passwordEnc: serviceAccounts.passwordEnc, accountId: serviceAccounts.id, tenantName: tenants.name })
      .from(serviceAccounts)
      .innerJoin(customers, eq(customers.id, serviceAccounts.customerId))
      .innerJoin(tenants, eq(tenants.id, serviceAccounts.tenantId))
      .where(and(eq(serviceAccounts.customerId, customerId), eq(serviceAccounts.type, 'hotspot')));
    if (!row?.passwordEnc) return;
    const message = `Welcome to ${row.tenantName} Wi-Fi. Your login: ${row.username} / ${decryptSecret(row.passwordEnc, tenantId)}. This phone connects automatically from now on.`;
    // jobId: once per account, however many purchases or polls follow.
    await this.messaging.queueSms(row.phone, message, { tenantId, messageClass: 'lifecycle', relatedType: 'service_account', relatedId: row.accountId, jobId: `hotspot-welcome:${row.accountId}` }).catch((err: unknown) => {
      this.logger.warn({ err, tenantId }, 'Hotspot welcome SMS not queued');
    });
  }

  /** Retention: portal sessions are short-lived; keep a day for support, then drop. */
  async purgeExpired(): Promise<{ purged: number }> {
    const rows = await this.db.asSystem((tx) =>
      tx.delete(portalSessions).where(lt(portalSessions.expiresAt, new Date(Date.now() - 86_400_000))).returning({ id: portalSessions.id }),
    );
    return { purged: rows.length };
  }
}
