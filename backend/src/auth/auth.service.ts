import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import {
  authTokens,
  customers,
  DEFAULT_AUTH_SETTINGS,
  invites,
  platformUsers,
  staffUsers,
  tenants,
  tenantSettings,
  type SuspensionReason,
  type TenantAuthSettings,
} from '../database/schema';
import { randomBytes } from 'node:crypto';
import { hashToken, randomToken } from '../common/crypto';
import { badRequest, forbidden, unauthorized } from '../common/errors';
import { normalizeKePhone } from '../common/zod.pipe';
import { MessagingService } from '../messaging/messaging.service';
import { AuditService } from '../audit/audit.service';
import type { PublicTenant } from '../tenancy/tenant-resolver.service';
import { AccountNoticesService, type AccountRef } from './account-notices.service';
import { GuessesService, type GuessedAccount } from './guesses.service';
import { MfaService } from './mfa/mfa.service';
import { assertGoodPassword, CUSTOMER_MIN, STAFF_MIN, STAFF_MIN_TWO_STEP } from './password-rules';
import { hashPassword, verifyPassword } from './passwords';
import { BLOCKED_MESSAGE, signInAccess } from './pay-only.rules';
import { SessionService, type IssuedSession } from './session.service';
import { OtpService, otpInvalid, steadyAnswer } from './otp.service';
import { MAX_WORKSPACES, SignInService, type SignInOutcome } from './sign-in.service';
import { waitsForSecondIsp } from './second-isp';

const INVITE_TTL_HOURS = 72;
const RESET_TTL_MINUTES = 60;
const SET_PASSWORD_TTL_HOURS = 72;
const VERIFY_TTL_HOURS = 72;

type Tx = Parameters<Parameters<DatabaseService['tx']>[0]>[0];

/** Easy to read out and type on a phone: no 0/O, 1/l/I. */
function temporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(10);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

type CustomerAuthRow = {
  id: string;
  phone: string;
  email: string | null;
  fullName: string;
  status: string;
  suspensionReason: SuspensionReason | null;
  passwordHash: string | null;
  passwordSetAt: Date | null;
};

export interface OtpRequestResult {
  /** Always true — response shape is identical for known and unknown accounts. */
  sent: true;
  channel: 'sms' | 'email';
  /**
   * Always null. Kept for API stability; never used as an existence signal.
   * @deprecated Clients must not display this as delivery confirmation.
   */
  destinationHint: null;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly sessions: SessionService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly otp: OtpService,
    private readonly signIn: SignInService,
    private readonly mfa: MfaService,
    private readonly guesses: GuessesService,
    private readonly notices: AccountNoticesService,
  ) {}

  // ======================= Tenant auth settings =======================

  async loadAuthSettings(tenantId: string): Promise<TenantAuthSettings> {
    const [s] = await this.db.withTenant(tenantId, (tx) =>
      tx.select({ auth: tenantSettings.auth }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)).limit(1),
    );
    return { ...DEFAULT_AUTH_SETTINGS, ...(s?.auth ?? {}), identifiers: { ...DEFAULT_AUTH_SETTINGS.identifiers, ...(s?.auth?.identifiers ?? {}) } };
  }

  // ======================= Subscriber password login =======================

  /** As typed, so that a phone number and the account number of the same person count apart and say nothing about each other. */
  private customerName(tenantId: string, identifier: string): GuessedAccount {
    return { kind: 'customer', tenantId, name: normalizeKePhone(identifier) ?? identifier };
  }

  /** Wrong tries for this name from this address: after a few, the page also asks for the robot check. */
  customerWrongTries(tenantId: string, identifier: string): Promise<number> {
    return this.guesses.wrongTries(this.customerName(tenantId, identifier));
  }

  /** Every name this person can sign in with, so a new password works at once. */
  private async clearGuesses(who: AccountRef): Promise<void> {
    if (who.type === 'platform_owner') {
      const [u] = await this.db.asSystem((tx) => tx.select({ email: platformUsers.email }).from(platformUsers).where(eq(platformUsers.id, who.id)));
      if (u) await this.guesses.clear([{ kind: 'platform', name: u.email }]);
    } else if (who.type === 'staff') {
      const [u] = await this.db.asSystem((tx) => tx.select({ email: staffUsers.email }).from(staffUsers).where(eq(staffUsers.id, who.id)));
      if (u?.email) await this.guesses.clear([{ kind: 'staff', name: u.email }]);
    } else if (who.type === 'subscriber' && who.tenantId) {
      const [c] = await this.db.asSystem((tx) => tx.select({ phone: customers.phone, email: customers.email, account: customers.accountNumber }).from(customers).where(eq(customers.id, who.id)));
      if (c) await this.guesses.clear([c.phone, c.email, c.account].filter((n): n is string => !!n).map((n) => this.customerName(who.tenantId!, n)));
    }
  }

  /** The shortest password this person may choose now. */
  private async minLength(who: AccountRef): Promise<number> {
    if (who.type === 'subscriber' || who.type === 'reseller') return CUSTOMER_MIN;
    return (await this.mfa.isEnrolled({ type: who.type, id: who.id, tenantId: who.tenantId })) ? STAFF_MIN_TWO_STEP : STAFF_MIN;
  }

  /** Whose link this is, so the new password can be checked before the link is used up. */
  private async linkOwner(token: string, purpose: 'password_reset' | 'password_set'): Promise<AccountRef | null> {
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({ type: authTokens.principalType, id: authTokens.principalId, tenantId: authTokens.tenantId })
        .from(authTokens)
        .where(and(eq(authTokens.tokenHash, hashToken(token)), eq(authTokens.purpose, purpose), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date()))),
    );
    return row ?? null;
  }

  /** Identifier + password. Honours tenant auth.passwordLogin and identifier toggles. */
  async subscriberLogin(tenant: PublicTenant, identifier: string, password: string): Promise<IssuedSession> {
    if (tenant.status === 'suspended' || tenant.status === 'purge_scheduled' || tenant.status === 'cancelled') {
      throw forbidden(
        'This ISP has paused service. Contact your provider — their NetPort workspace is suspended.',
        'TENANT_SUSPENDED',
      );
    }
    const auth = await this.loadAuthSettings(tenant.id);
    if (!auth.passwordLogin) throw forbidden('Password login is disabled for this provider', 'PASSWORD_LOGIN_DISABLED');

    const customer = await this.db.withTenant(tenant.id, (tx) => this.findCustomerByIdentifier(tx, tenant.id, identifier.trim(), auth));
    const name = this.customerName(tenant.id, identifier);
    const guess = await this.guesses.take(name, { type: 'subscriber', ids: customer ? [customer.id] : [] });
    const ok = await verifyPassword(guess.allowed ? customer?.passwordHash : null, password);
    if (!customer || !ok) {
      await this.audit.record({
        action: !guess.allowed ? 'security.login_blocked' : customer && guess.last ? 'security.account_locked' : 'security.login_failed',
        targetType: 'customer',
        targetId: customer?.id,
        tenantId: tenant.id,
        scope: 'tenant',
        metadata: customer ? {} : { unknownUser: true },
      });
      throw unauthorized('Incorrect account or password', 'INVALID_CREDENTIALS');
    }
    await this.guesses.forgive(name);
    if (signInAccess(customer) === 'blocked') throw forbidden(BLOCKED_MESSAGE, 'ACCOUNT_SUSPENDED');
    if (!customer.passwordHash || !customer.passwordSetAt) {
      throw forbidden('Set a password using the link from your provider before signing in', 'PASSWORD_NOT_SET');
    }

    await this.db.withTenant(tenant.id, (tx) =>
      tx
        .update(customers)
        .set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() })
        .where(eq(customers.id, customer.id)),
    );
    return this.sessions.issue('subscriber', customer.id, tenant.id);
  }

  /**
   * Silent forgot-password for subscribers. Prefer email magic link; SMS only when
   * allowSmsPasswordReset and the customer has no email, or one that does not work.
   */
  async subscriberForgotPassword(tenant: PublicTenant, identifier: string): Promise<{ success: true; message: string }> {
    // True for everybody: known or not, and also when we cannot reach them.
    const message = 'If we find your account, we send a reset link to the email or phone number we have for it. Nothing after a few minutes? Contact your provider.';
    const auth = await this.loadAuthSettings(tenant.id);
    // Answer after the same time whether or not the account exists, and before any SMS provider does.
    await steadyAnswer(this.sendSubscriberReset(tenant, identifier, auth), (err) => this.logger.error({ err, tenantId: tenant.id }, 'Password reset link failed'));
    return { success: true, message };
  }

  private async sendSubscriberReset(tenant: PublicTenant, identifier: string, auth: TenantAuthSettings): Promise<void> {
    const customer = await this.db.withTenant(tenant.id, (tx) => this.findCustomerByIdentifier(tx, tenant.id, identifier.trim(), auth));
    if (!customer) return;
    const token = await this.newLinkToken({ tenantId: tenant.id, purpose: 'password_reset', principalType: 'subscriber', principalId: customer.id, ttlMs: RESET_TTL_MINUTES * 60_000 });
    if (!token) return;
    const link = await this.subscriberAuthLink(tenant, 'reset-password', token);
    const body = `Reset your ${tenant.name} password (expires in ${RESET_TTL_MINUTES} minutes, single use):\n${link}\n\nIf this wasn't you, ignore this message.`;

    if (customer.email && (await this.emailOrNoSms(tenant.id, customer.email, auth))) {
      await this.messaging.queueEmail(
        { to: customer.email, subject: `Reset your ${tenant.name} password`, text: body, buttonLabel: 'Reset password' },
        undefined,
        { tenantId: tenant.id, messageClass: 'password_reset', usefulUntil: new Date(Date.now() + RESET_TTL_MINUTES * 60_000) },
      );
    } else if (auth.allowSmsPasswordReset) {
      await this.deliverSubscriberAuthSms(tenant.id, customer.phone, body);
    }
  }

  /**
   * Whether the link goes by email. An address that does not work gives way to SMS where the ISP
   * allows it; without SMS it is still handed over, so the delivery log tells staff why it did not go.
   */
  private async emailOrNoSms(tenantId: string, email: string, auth: TenantAuthSettings): Promise<boolean> {
    return !auth.allowSmsPasswordReset || (await this.messaging.emailWorks(tenantId, email));
  }

  /**
   * A single-use link token, or null when this person was already sent enough of them in the last
   * hour: nobody may fill someone's inbox, or spend an ISP's SMS credits, from a public form.
   */
  private async newLinkToken(input: Pick<typeof authTokens.$inferInsert, 'tenantId' | 'purpose' | 'principalType' | 'principalId'> & { ttlMs: number }): Promise<string | null> {
    const { ttlMs, ...row } = input;
    return this.db.asSystem(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`link:${row.principalId}`}, 0))`);
      const [{ n }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(authTokens)
        .where(and(eq(authTokens.principalId, row.principalId), eq(authTokens.purpose, row.purpose), gt(authTokens.createdAt, sql`now() - interval '1 hour'`)));
      if (n >= env.OTP_MAX_SENDS_PER_HOUR) {
        this.logger.warn({ tenantId: row.tenantId, purpose: row.purpose }, 'Link not sent: hourly limit for this person');
        return null;
      }
      const token = randomToken(32);
      await tx.insert(authTokens).values({ ...row, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ttlMs) });
      return token;
    });
  }

  /** The password changed: links that could change it again stop working. */
  private async voidPasswordLinks(tx: Tx, principalId: string): Promise<void> {
    await tx
      .update(authTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(authTokens.principalId, principalId), inArray(authTokens.purpose, ['password_reset', 'password_set']), isNull(authTokens.usedAt)));
  }

  /** Only for the holder of a working link. Undoes the whole transaction, so the link works again once the suspension is lifted. */
  private async refuseBlocked(tx: Tx, customerId: string): Promise<void> {
    const [c] = await tx.select({ status: customers.status, suspensionReason: customers.suspensionReason }).from(customers).where(and(eq(customers.id, customerId), isNull(customers.deletedAt)));
    if (c && signInAccess(c) === 'blocked') throw forbidden(BLOCKED_MESSAGE, 'ACCOUNT_SUSPENDED');
  }

  /** Consume a password_set token (first-time / imported customers) and issue a session. */
  async setSubscriberPassword(token: string, password: string): Promise<IssuedSession> {
    const owner = await this.linkOwner(token, 'password_set');
    if (!owner) throw badRequest('TOKEN_INVALID', 'This set-password link is invalid or has expired');
    await assertGoodPassword(password, CUSTOMER_MIN);
    const passwordHash = await hashPassword(password);
    const row = await this.db.asSystem(async (tx) => {
      const [t] = await tx
        .update(authTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(authTokens.tokenHash, hashToken(token)),
            eq(authTokens.purpose, 'password_set'),
            eq(authTokens.principalType, 'subscriber'),
            isNull(authTokens.usedAt),
            gt(authTokens.expiresAt, new Date()),
          ),
        )
        .returning();
      if (!t) throw badRequest('TOKEN_INVALID', 'This set-password link is invalid or has expired');
      await this.refuseBlocked(tx, t.principalId);
      await this.voidPasswordLinks(tx, t.principalId);
      const [c] = await tx
        .update(customers)
        .set({
          passwordHash,
          passwordSetAt: new Date(),
          mustChangePassword: false,
          failedLoginCount: 0,
          lockedUntil: null,
        })
        .where(and(eq(customers.id, t.principalId), isNull(customers.deletedAt)))
        .returning({ id: customers.id });
      if (!c) throw badRequest('TOKEN_INVALID', 'This set-password link is invalid or has expired');
      return t;
    });
    await this.clearGuesses({ type: 'subscriber', id: row.principalId, tenantId: row.tenantId });
    await this.sessions.revokeAllFor('subscriber', row.principalId, 'password_set');
    await this.audit.record({
      action: 'password.set',
      targetType: 'customer',
      targetId: row.principalId,
      tenantId: row.tenantId,
      scope: 'tenant',
    });
    return this.sessions.issue('subscriber', row.principalId, row.tenantId);
  }

  /**
   * Issue a first-time set-password token and deliver via email (preferred) or SMS.
   * Used after customer create / CSV import. Failures are logged; callers should not fail the create.
   * `newConnection`: someone just connected who never had a password: always by SMS, and by email too if they gave one.
   */
  async issueSubscriberSetPassword(input: {
    tenantId: string;
    tenantName: string;
    tenantSlug: string;
    customerId: string;
    email: string | null;
    phone: string;
    fullName: string;
    newConnection?: boolean;
  }): Promise<void> {
    const auth = await this.loadAuthSettings(input.tenantId);
    const token = randomToken(32);
    await this.db.asSystem((tx) =>
      tx.insert(authTokens).values({
        tenantId: input.tenantId,
        purpose: 'password_set',
        principalType: 'subscriber',
        principalId: input.customerId,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + SET_PASSWORD_TTL_HOURS * 3_600_000),
      }),
    );
    const tenant: PublicTenant = { id: input.tenantId, slug: input.tenantSlug, name: input.tenantName, status: 'active' };
    const link = await this.subscriberAuthLink(tenant, 'set-password', token);
    const text = `Hi ${input.fullName},\n\nSet your ${input.tenantName} portal password (expires in ${SET_PASSWORD_TTL_HOURS} hours):\n${link}\n\nAfter that you can sign in with your phone, email, or account number.`;

    try {
      if (input.newConnection) {
        await this.deliverSubscriberAuthSms(input.tenantId, input.phone, `${input.tenantName}: you are connected. Set your own password to see your package and pay: ${link}`);
      }
      if (input.email && (await this.emailOrNoSms(input.tenantId, input.email, auth))) {
        await this.messaging.queueEmail(
          { to: input.email, subject: `Set your ${input.tenantName} password`, text, buttonLabel: 'Set password' },
          undefined,
          { tenantId: input.tenantId, messageClass: 'password_reset', usefulUntil: new Date(Date.now() + SET_PASSWORD_TTL_HOURS * 3_600_000) },
        );
      } else if (input.newConnection) {
        // Already sent by SMS above.
      } else if (auth.allowSmsPasswordReset) {
        await this.deliverSubscriberAuthSms(input.tenantId, input.phone, `Set your ${input.tenantName} password: ${link}`);
      } else {
        this.logger.warn({ customerId: input.customerId, tenantId: input.tenantId }, 'Set-password skipped: no email and SMS reset disabled');
      }
    } catch (err) {
      this.logger.error({ err, customerId: input.customerId, tenantId: input.tenantId }, 'Set-password delivery failed');
    }
  }

  /**
   * Staff gave the customer a temporary password (§23). It goes only to the customer, by SMS;
   * staff never see it. They must choose their own at the next sign-in, and every device
   * signed in before is signed out.
   */
  async issueSubscriberTemporaryPassword(input: { tenantId: string; tenantName: string; customerId: string; phone: string }): Promise<{ sent: boolean }> {
    const temp = temporaryPassword();
    const passwordHash = await hashPassword(temp);
    await this.db.withTenant(input.tenantId, (tx) =>
      tx
        .update(customers)
        .set({ passwordHash, passwordSetAt: new Date(), mustChangePassword: true, failedLoginCount: 0, lockedUntil: null })
        .where(eq(customers.id, input.customerId)),
    );
    await this.clearGuesses({ type: 'subscriber', id: input.customerId, tenantId: input.tenantId });
    await this.sessions.revokeAllFor('subscriber', input.customerId, 'temporary_password');
    const r = await this.messaging
      .sendAuthSms({
        tenantId: input.tenantId,
        to: input.phone,
        message: `${input.tenantName}: your temporary portal password is ${temp}. Sign in and choose a new one.`,
        messageClass: 'password_reset',
      })
      .catch((err: unknown) => {
        this.logger.error({ err, tenantId: input.tenantId }, 'Temporary password SMS failed');
        return { sent: false as const };
      });
    return { sent: r.sent };
  }

  // ======================= Subscriber OTP =======================

  /**
   * Identifier may be a phone number, email, or account number.
   * Response is identical for known/unknown accounts and delivery failures
   * (no destinationHint, never OTP_DELIVERY_FAILED) to avoid account enumeration.
   * Gated by tenant auth.otpLogin (off by default).
   */
  async requestOtp(tenant: PublicTenant, identifier: string): Promise<OtpRequestResult> {
    if (tenant.status === 'suspended' || tenant.status === 'purge_scheduled' || tenant.status === 'cancelled') {
      throw forbidden(
        'This ISP has paused service. Contact your provider — their NetPort workspace is suspended.',
        'TENANT_SUSPENDED',
      );
    }
    const auth = await this.loadAuthSettings(tenant.id);
    if (!auth.otpLogin) throw forbidden('One-time code login is disabled for this provider', 'OTP_LOGIN_DISABLED');

    const trimmed = identifier.trim();
    const isEmail = trimmed.includes('@');
    const channel: 'sms' | 'email' = isEmail ? 'email' : 'sms';
    const generic: OtpRequestResult = {
      sent: true,
      channel,
      destinationHint: null,
      expiresInSeconds: env.OTP_TTL_SECONDS,
      resendAfterSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
    };

    const deliver = await this.db.withTenant(tenant.id, async (tx) => {
      const customer = await this.findCustomerByIdentifier(tx, tenant.id, trimmed, auth);
      const dest = channel === 'email' ? customer?.email : customer?.phone;
      if (!customer || !dest) return null;
      return this.otp.issue(tx, { tenantId: tenant.id, customerId: customer.id, channel, destination: dest, phone: customer.phone }, (code, minutes) => ({
        text: `${code} is your ${tenant.name} login code. It expires in ${minutes} min. Never share it.`,
        subject: `${tenant.name} login code`,
      }));
    });
    // After the transaction: a slow SMS provider must hold neither a database connection nor the
    // answer, which would tell a stranger that the account exists.
    await steadyAnswer(deliver?.());
    return generic;
  }

  async verifyOtp(tenant: PublicTenant, identifier: string, code: string): Promise<IssuedSession> {
    const auth = await this.loadAuthSettings(tenant.id);
    if (!auth.otpLogin) throw forbidden('One-time code login is disabled for this provider', 'OTP_LOGIN_DISABLED');

    const found = await this.db.withTenant(tenant.id, async (tx): Promise<{ id: string; blocked: boolean } | null> => {
      const customer = await this.findCustomerByIdentifier(tx, tenant.id, identifier.trim(), auth);
      if (!customer || !(await this.otp.consume(tx, customer.id, code))) return null;
      // Said after this transaction, so that the code stays used.
      if (signInAccess(customer) === 'blocked') return { id: customer.id, blocked: true };
      await tx.update(customers).set({ lastLoginAt: new Date() }).where(eq(customers.id, customer.id));
      return { id: customer.id, blocked: false };
    });
    if (!found) throw otpInvalid();
    if (found.blocked) throw forbidden(BLOCKED_MESSAGE, 'ACCOUNT_SUSPENDED');
    return this.sessions.issue('subscriber', found.id, tenant.id);
  }

  private async findCustomerByIdentifier(
    tx: Tx,
    tenantId: string,
    identifier: string,
    auth: TenantAuthSettings = DEFAULT_AUTH_SETTINGS,
  ): Promise<CustomerAuthRow | null> {
    const phone = normalizeKePhone(identifier);
    const isEmail = identifier.includes('@');
    if (isEmail && !auth.identifiers.email) return null;
    if (!isEmail && phone && !auth.identifiers.phone) return null;
    if (!isEmail && !phone && !auth.identifiers.accountNumber) return null;

    const where = isEmail
      ? sql`lower(${customers.email}) = ${identifier.toLowerCase()}`
      : phone
        ? eq(customers.phone, phone)
        : sql`upper(${customers.accountNumber}) = ${identifier.toUpperCase()}`;
    const [c] = await tx
      .select({
        id: customers.id,
        phone: customers.phone,
        email: customers.email,
        fullName: customers.fullName,
        status: customers.status,
        suspensionReason: customers.suspensionReason,
        passwordHash: customers.passwordHash,
        passwordSetAt: customers.passwordSetAt,
      })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), isNull(customers.deletedAt), where))
      .limit(1);
    if (c && isEmail && !c.email) return null;
    return c ?? null;
  }

  private async subscriberPortalBase(tenant: PublicTenant): Promise<string> {
    if (env.TENANT_BASE_DOMAIN && env.TENANT_BASE_DOMAIN !== 'localhost') {
      return `https://${tenant.slug}.${env.TENANT_BASE_DOMAIN}`;
    }
    const base = env.PUBLIC_APP_URL.replace(/\/$/, '');
    return `${base}`;
  }

  private async subscriberAuthLink(tenant: PublicTenant, path: 'reset-password' | 'set-password', token: string): Promise<string> {
    const base = await this.subscriberPortalBase(tenant);
    const q = new URLSearchParams({ token });
    if (!env.TENANT_BASE_DOMAIN || env.TENANT_BASE_DOMAIN === 'localhost') {
      q.set('tenant', tenant.slug);
    }
    return `${base}/auth/${path}?${q.toString()}`;
  }

  /**
   * SMS for subscriber password reset / set-password.
   * Uses MessagingService.sendAuthSms (prepaid debit; soft-fail when unpaid).
   * Never throws — callers always keep a generic anti-enumeration response.
   */
  private async deliverSubscriberAuthSms(tenantId: string, phone: string, message: string): Promise<void> {
    try {
      const [settings] = await this.db.withTenant(tenantId, (tx) =>
        tx.select({ senderId: tenantSettings.smsSenderId }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)).limit(1),
      );
      const r = await this.messaging.sendAuthSms({
        tenantId,
        to: phone,
        message,
        senderId: settings?.senderId,
        messageClass: 'password_reset',
      });
      if (!r.sent) {
        this.logger.warn({ tenantId, reason: r.reason }, 'Subscriber auth SMS not sent (credits or delivery)');
      }
    } catch (err) {
      this.logger.error({ err, tenantId }, 'Subscriber auth SMS unexpected failure');
    }
  }

  // ======================= Invites =======================

  /** Creates an invite token and emails the link. Caller is responsible for the principal row existing. */
  async createInvite(input: {
    principalType: 'staff' | 'platform_owner';
    principalId: string;
    tenantId: string | null;
    email: string;
    inviterName: string;
    workspaceName: string;
    invitedByType: 'staff' | 'platform_owner' | 'system';
    invitedById: string | null;
  }): Promise<{ inviteId: string; expiresAt: Date }> {
    const token = randomToken(32);
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3_600_000);
    const [row] = await this.db.asSystem(async (tx) => {
      await tx
        .update(invites)
        .set({ revokedAt: new Date() })
        .where(and(eq(invites.principalId, input.principalId), isNull(invites.usedAt), isNull(invites.revokedAt)));
      return tx
        .insert(invites)
        .values({
          tenantId: input.tenantId,
          principalType: input.principalType,
          principalId: input.principalId,
          email: input.email,
          tokenHash: hashToken(token),
          expiresAt,
          invitedByType: input.invitedByType,
          invitedById: input.invitedById,
        })
        .returning({ id: invites.id });
    });
    let inviteBase = env.PUBLIC_APP_URL.replace(/\/$/, '');
    let staffHint = `${inviteBase}/auth/staff`;
    let installUrl = '';
    if (input.tenantId && env.TENANT_BASE_DOMAIN && env.TENANT_BASE_DOMAIN !== 'localhost') {
      const [tenantRow] = await this.db.asSystem((tx) =>
        tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, input.tenantId!)).limit(1),
      );
      if (tenantRow?.slug) {
        inviteBase = `https://${tenantRow.slug}.${env.TENANT_BASE_DOMAIN}`;
        staffHint = `${inviteBase}/auth/staff`;
        installUrl = `${inviteBase}/install?app=staff`;
      }
    } else if (input.tenantId) {
      const [tenantRow] = await this.db.asSystem((tx) =>
        tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, input.tenantId!)).limit(1),
      );
      if (tenantRow?.slug) {
        staffHint = `${inviteBase}/auth/staff?tenant=${encodeURIComponent(tenantRow.slug)}`;
        installUrl = `${inviteBase}/install?tenant=${encodeURIComponent(tenantRow.slug)}&app=staff`;
      }
    }
    const link = `${inviteBase}/auth/accept-invite?token=${encodeURIComponent(token)}`;
    await this.messaging.queueEmail(
      {
        to: input.email,
        subject: `You're invited to ${input.workspaceName} on NetPort`,
        text:
          `${input.inviterName} invited you to ${input.workspaceName}.\n\nSet your password here (the link works once, for ${INVITE_TTL_HOURS} hours):\n${link}\n\nAfter that, sign in at:\n${staffHint}\n\n` +
          (installUrl ? `Put the staff app on your phone's home screen (open this on your phone):\n${installUrl}\n\n` : '') +
          `If you weren't expecting this, ignore this email.`,
        buttonLabel: installUrl ? ['Accept invite', 'Sign in', 'Install the staff app'] : ['Accept invite', 'Sign in'],
      },
      `invite:${row.id}`,
      { tenantId: input.tenantId, messageClass: 'staff', urgent: true, usefulUntil: expiresAt },
    );
    return { inviteId: row.id, expiresAt };
  }

  async describeInvite(token: string) {
    const [inv] = await this.db.asSystem((tx) => tx.select().from(invites).where(eq(invites.tokenHash, hashToken(token))).limit(1));
    if (!inv || inv.usedAt || inv.revokedAt || inv.expiresAt < new Date()) {
      throw badRequest('INVITE_INVALID', 'This invitation link is invalid or has expired');
    }
    let workspace: string | null = null;
    if (inv.tenantId) {
      const [t] = await this.db.asSystem((tx) => tx.select({ name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, inv.tenantId!)));
      workspace = t?.name ?? null;
    }
    return { email: inv.email, principalType: inv.principalType, workspaceName: workspace ?? 'NetPort Platform', expiresAt: inv.expiresAt.toISOString() };
  }

  /** Accepts an invitation; the person then goes through the same second-factor rules as a sign-in. */
  async acceptInvite(token: string, password: string, fullName?: string): Promise<SignInOutcome> {
    const [open] = await this.db.asSystem((tx) =>
      tx.select({ type: invites.principalType, id: invites.principalId, tenantId: invites.tenantId }).from(invites).where(and(eq(invites.tokenHash, hashToken(token)), isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, new Date()))),
    );
    if (!open) throw badRequest('INVITE_INVALID', 'This invitation link is invalid or has expired');
    await assertGoodPassword(password, await this.minLength(open));
    const passwordHash = await hashPassword(password);
    const inv = await this.db.asSystem(async (tx) => {
      const [i] = await tx
        .update(invites)
        .set({ usedAt: new Date() })
        .where(and(eq(invites.tokenHash, hashToken(token)), isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, new Date())))
        .returning();
      if (!i) throw badRequest('INVITE_INVALID', 'This invitation link is invalid or has expired');
      if (i.principalType === 'staff') {
        const [u] = await tx
          .update(staffUsers)
          .set({ passwordHash, status: 'active', emailVerifiedAt: new Date(), ...(fullName ? { fullName } : {}) })
          // Suspended after being invited: the link in their inbox must not let them back in.
          .where(and(eq(staffUsers.id, i.principalId), eq(staffUsers.tenantId, i.tenantId!), ne(staffUsers.status, 'suspended')))
          .returning({ id: staffUsers.id });
        if (!u) throw badRequest('INVITE_INVALID', 'This invitation is no longer valid');
      } else {
        const [u] = await tx
          .update(platformUsers)
          .set({ passwordHash, status: 'active', ...(fullName ? { fullName } : {}) })
          .where(and(eq(platformUsers.id, i.principalId), ne(platformUsers.status, 'disabled')))
          .returning({ id: platformUsers.id });
        if (!u) throw badRequest('INVITE_INVALID', 'This invitation is no longer valid');
      }
      return i;
    });
    await this.audit.record({
      action: 'invite.accept',
      targetType: inv.principalType,
      targetId: inv.principalId,
      tenantId: inv.tenantId,
      scope: inv.tenantId ? 'tenant' : 'platform',
    });
    return this.signIn.afterInvite({ type: inv.principalType, id: inv.principalId, tenantId: inv.tenantId });
  }

  // ======================= Email verification =======================

  /**
   * One self-registered ISP per confirmed owner email; closed ones count until they are erased.
   * True for an owner still waiting whose email already owns another ISP, unless NetPort allowed it
   * (its invitation to this owner is the record of that). Staff of several ISPs are not touched.
   */
  private async isSecondIsp(tx: Tx, staffId: string): Promise<boolean> {
    const res = await tx.execute(sql`select ${waitsForSecondIsp(sql`s`)} as waits from staff_users s where s.id = ${staffId}`);
    return (res.rows[0] as { waits: boolean } | undefined)?.waits === true;
  }

  /** The confirmation link, or, for an email that already owns an ISP, the way back to it. The page says the same for both. */
  async sendEmailVerification(tenantId: string, staffId: string, email: string, workspaceName: string): Promise<void> {
    const token = await this.newLinkToken({ tenantId, purpose: 'email_verify', principalType: 'staff', principalId: staffId, ttlMs: VERIFY_TTL_HOURS * 3_600_000 });
    if (!token) return;
    if (await this.db.asSystem((tx) => this.isSecondIsp(tx, staffId))) {
      const app = env.PUBLIC_APP_URL.replace(/\/$/, '');
      const ask = env.EMAIL_REPLY_TO ? `write to ${env.EMAIL_REPLY_TO}` : 'contact NetPort support';
      await this.messaging.queueEmail(
        {
          to: email,
          subject: 'You already have an ISP on NetPort',
          text:
            `Someone used this email to register a new ISP called ${workspaceName}. This email already has an ISP on NetPort, so the new one was not opened.\n\n` +
            `Sign in to the one you have:\n${app}/auth/staff\n\nForgot your password?\n${app}/auth/forgot-password?type=staff\n\n` +
            `Was that ISP closed, or do you run a second one? Please ${ask} and we will help you.\n\nIf this wasn't you, you can ignore this email.`,
          buttonLabel: ['Sign in', 'Reset password'],
        },
        undefined,
        { tenantId, messageClass: 'staff', brand: 'netport', urgent: true, usefulUntil: new Date(Date.now() + VERIFY_TTL_HOURS * 3_600_000) },
      );
      return;
    }
    const link = `${env.PUBLIC_APP_URL}/auth/verify-email?token=${encodeURIComponent(token)}`;
    await this.messaging.queueEmail(
      {
        to: email,
        subject: `Verify your email for ${workspaceName}`,
        text: `Welcome to NetPort!\n\nConfirm your email address to activate ${workspaceName}:\n${link}\n\nThis link expires in ${VERIFY_TTL_HOURS} hours.`,
        buttonLabel: 'Verify email',
      },
      undefined,
      { tenantId, messageClass: 'staff', brand: 'netport', urgent: true, usefulUntil: new Date(Date.now() + VERIFY_TTL_HOURS * 3_600_000) },
    );
  }

  /** Without a workspace the email alone finds the account, as at sign-in. The answer never says whether it did. */
  async resendVerification(tenant: PublicTenant | null, email: string): Promise<void> {
    const send = async () => {
      for (const u of await this.staffByEmail(email, tenant)) {
        if (!u.verified) await this.sendEmailVerification(u.tenantId, u.id, u.email, u.workspace);
      }
    };
    await steadyAnswer(send(), (err) => this.logger.error({ err }, 'Verification link failed'));
  }

  /** Active staff accounts of this email, in one workspace or in all that are open. */
  private async staffByEmail(email: string, tenant: PublicTenant | null) {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ id: staffUsers.id, email: staffUsers.email, tenantId: staffUsers.tenantId, verifiedAt: staffUsers.emailVerifiedAt, workspace: tenants.name })
        .from(staffUsers)
        .innerJoin(tenants, eq(tenants.id, staffUsers.tenantId))
        .where(
          and(
            sql`lower(${staffUsers.email}) = ${email.toLowerCase()}`,
            eq(staffUsers.status, 'active'),
            isNull(tenants.deletedAt),
            ne(tenants.status, 'cancelled'),
            tenant ? eq(staffUsers.tenantId, tenant.id) : undefined,
          ),
        )
        // Confirmed accounts first, so sign-ups by strangers cannot push a real one past the limit.
        .orderBy(sql`${staffUsers.emailVerifiedAt} is null`, tenants.name)
        .limit(MAX_WORKSPACES),
    );
    return rows.map((r) => ({ id: r.id, email: r.email!, tenantId: r.tenantId, workspace: r.workspace, verified: !!r.verifiedAt }));
  }

  async verifyEmail(token: string): Promise<{ verified: true; tenantSlug: string | null }> {
    return this.db.asSystem(async (tx) => {
      const [t] = await tx
        .update(authTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(authTokens.tokenHash, hashToken(token)), eq(authTokens.purpose, 'email_verify'), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())))
        .returning();
      if (!t) throw badRequest('TOKEN_INVALID', 'This verification link is invalid or has expired');
      // Two sign-ups waiting on the same email: only the first one confirmed opens (the lock makes them take turns).
      const [who] = await tx.select({ email: staffUsers.email }).from(staffUsers).where(eq(staffUsers.id, t.principalId));
      if (who?.email) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`owner:${who.email.toLowerCase()}`}, 0))`);
      if (await this.isSecondIsp(tx, t.principalId)) {
        throw badRequest('EMAIL_HAS_ISP', 'This email already has an ISP on NetPort. Sign in to that one, or ask NetPort support to open a second one for you.');
      }
      const [staff] = await tx
        .update(staffUsers)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(staffUsers.id, t.principalId))
        .returning({ isOwner: staffUsers.isOwner });
      let slug: string | null = null;
      if (t.tenantId) {
        const [tenant] = await tx.select({ slug: tenants.slug, verified: tenants.emailVerifiedAt }).from(tenants).where(eq(tenants.id, t.tenantId));
        slug = tenant?.slug ?? null;
        if (staff?.isOwner && !tenant?.verified) {
          await tx.update(tenants).set({ emailVerifiedAt: new Date() }).where(eq(tenants.id, t.tenantId));
        }
      }
      return { verified: true as const, tenantSlug: slug };
    });
  }

  // ======================= Password reset =======================

  /**
   * One link for each account of this email; staff of several ISPs get one per ISP, which it names.
   * Answered after the same time for everybody, so it does not tell who has an account.
   */
  async forgotPassword(input: { email: string; principal: 'staff' | 'platform_owner'; tenant: PublicTenant | null }): Promise<void> {
    await steadyAnswer(this.sendPasswordResets(input), (err) => this.logger.error({ err }, 'Password reset link failed'));
  }

  private async sendPasswordResets(input: { email: string; principal: 'staff' | 'platform_owner'; tenant: PublicTenant | null }): Promise<void> {
    const email = input.email.toLowerCase();
    let targets: { id: string; tenantId: string | null; email: string; workspace?: string }[] = [];
    if (input.principal === 'platform_owner') {
      const [u] = await this.db.asSystem((tx) =>
        tx.select({ id: platformUsers.id, email: platformUsers.email }).from(platformUsers).where(sql`lower(${platformUsers.email}) = ${email}`).limit(1),
      );
      if (u) targets = [{ ...u, tenantId: null }];
    } else {
      const found = await this.staffByEmail(email, input.tenant);
      const confirmed = found.filter((u) => u.verified);
      // An unconfirmed sign-up may be a stranger's: left out once there is a real account.
      targets = confirmed.length ? confirmed : found;
    }
    for (const target of targets) await this.sendPasswordReset(input.principal, target);
  }

  private async sendPasswordReset(principal: 'staff' | 'platform_owner', target: { id: string; tenantId: string | null; email: string; workspace?: string }): Promise<void> {
    const token = await this.newLinkToken({ tenantId: target.tenantId, purpose: 'password_reset', principalType: principal, principalId: target.id, ttlMs: RESET_TTL_MINUTES * 60_000 });
    if (!token) return;
    const link = `${env.PUBLIC_APP_URL}/auth/reset-password?token=${encodeURIComponent(token)}`;
    await this.messaging.queueEmail(
      {
        to: target.email,
        subject: target.workspace ? `Reset your NetPort password for ${target.workspace}` : 'Reset your NetPort password',
        text: `Someone requested a password reset for your ${target.workspace ? `account at ${target.workspace}` : 'NetPort account'}.\n\nReset it here (expires in ${RESET_TTL_MINUTES} minutes, single use):\n${link}\n\nIf this wasn't you, you can ignore this email.`,
        buttonLabel: 'Reset password',
      },
      undefined,
      { tenantId: target.tenantId, messageClass: 'password_reset', brand: 'netport', usefulUntil: new Date(Date.now() + RESET_TTL_MINUTES * 60_000) },
    );
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const owner = await this.linkOwner(token, 'password_reset');
    if (!owner) throw badRequest('TOKEN_INVALID', 'This reset link is invalid or has expired');
    await assertGoodPassword(password, await this.minLength(owner));
    const passwordHash = await hashPassword(password);
    const t = await this.db.asSystem(async (tx) => {
      const [row] = await tx
        .update(authTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(authTokens.tokenHash, hashToken(token)), eq(authTokens.purpose, 'password_reset'), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())))
        .returning();
      if (!row) throw badRequest('TOKEN_INVALID', 'This reset link is invalid or has expired');
      await this.voidPasswordLinks(tx, row.principalId);
      if (row.principalType === 'staff') {
        await tx.update(staffUsers).set({ passwordHash, failedLoginCount: 0, lockedUntil: null }).where(eq(staffUsers.id, row.principalId));
      } else if (row.principalType === 'platform_owner') {
        await tx.update(platformUsers).set({ passwordHash, failedLoginCount: 0, lockedUntil: null }).where(eq(platformUsers.id, row.principalId));
      } else if (row.principalType === 'subscriber') {
        await this.refuseBlocked(tx, row.principalId);
        await tx
          .update(customers)
          .set({
            passwordHash,
            passwordSetAt: new Date(),
            mustChangePassword: false,
            failedLoginCount: 0,
            lockedUntil: null,
          })
          .where(eq(customers.id, row.principalId));
      }
      return row;
    });
    const who: AccountRef = { type: t.principalType, id: t.principalId, tenantId: t.tenantId };
    await this.clearGuesses(who);
    await this.sessions.revokeAllFor(t.principalType, t.principalId, 'password_reset');
    void this.notices.changed(who, 'password');
    await this.audit.record({
      action: 'password.reset',
      targetType: t.principalType === 'subscriber' ? 'customer' : t.principalType,
      targetId: t.principalId,
      tenantId: t.tenantId,
      scope: t.tenantId ? 'tenant' : 'platform',
    });
  }

  /** Changing a password also signs out every other device and voids reset links already sent. */
  async changePassword(
    type: 'staff' | 'platform_owner' | 'subscriber',
    id: string,
    tenantId: string | null,
    current: string,
    next: string,
    sessionId: string,
  ): Promise<void> {
    await this.replacePassword(type, id, tenantId, current, next);
    void this.notices.changed({ type, id, tenantId }, 'password');
    await this.db.asSystem((tx) => this.voidPasswordLinks(tx, id));
    await this.sessions.revokeOthers(type, id, sessionId, 'password_changed');
  }

  private async replacePassword(type: 'staff' | 'platform_owner' | 'subscriber', id: string, tenantId: string | null, current: string, next: string): Promise<void> {
    if (type === 'subscriber') {
      if (!tenantId) throw badRequest('TENANT_REQUIRED', 'Subscriber password change requires a tenant');
      const [u] = await this.db.withTenant(tenantId, (tx) =>
        tx.select({ passwordHash: customers.passwordHash }).from(customers).where(eq(customers.id, id)).limit(1),
      );
      if (!(await verifyPassword(u?.passwordHash, current))) throw badRequest('INVALID_CREDENTIALS', 'Current password is incorrect');
      await assertGoodPassword(next, CUSTOMER_MIN);
      const passwordHash = await hashPassword(next);
      await this.db.withTenant(tenantId, (tx) =>
        tx.update(customers).set({ passwordHash, passwordSetAt: new Date(), mustChangePassword: false }).where(eq(customers.id, id)),
      );
      return;
    }
    const table = type === 'staff' ? staffUsers : platformUsers;
    const run = <T>(fn: (tx: Tx) => Promise<T>) => (tenantId ? this.db.withTenant(tenantId, fn) : this.db.asSystem(fn));
    const [u] = await run((tx) => tx.select({ passwordHash: table.passwordHash }).from(table).where(eq(table.id, id)).limit(1));
    if (!(await verifyPassword(u?.passwordHash, current))) throw badRequest('INVALID_CREDENTIALS', 'Current password is incorrect');
    await assertGoodPassword(next, await this.minLength({ type, id, tenantId }));
    const passwordHash = await hashPassword(next);
    await run((tx) => tx.update(table).set({ passwordHash }).where(eq(table.id, id)));
  }
}
