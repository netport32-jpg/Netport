import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { DatabaseService, type Tx } from '../database/database.service';
import { platformUsers, staffUsers, tenants } from '../database/schema';
import { currentStore } from '../common/context';
import { forbidden, tooMany, unauthorized } from '../common/errors';
import { AuditService } from '../audit/audit.service';
import { MessagingService } from '../messaging/messaging.service';
import type { PublicTenant } from '../tenancy/tenant-resolver.service';
import { verifyPassword } from './passwords';
import { SessionService, type IssuedSession, type SessionProof } from './session.service';
import { MFA_GRACE_DAYS, MfaService, type MfaMethod, type MfaProof, type MfaSubject } from './mfa/mfa.service';
import { describeDevice } from './device';
import { AccountNoticesService } from './account-notices.service';
import { GuessesService, type GuessedAccount } from './guesses.service';

/** Wrong second-step codes. Only someone who already has the password can enter one. */
const LOCK_AFTER_FAILURES = 5;
const LOCK_MINUTES = 15;
/** A password can't fan out over more workspaces than this in one sign-in. */
export const MAX_WORKSPACES = 20;

type PasskeyOptions = Awaited<ReturnType<MfaService['passkeyAuthOptions']>>;

/** What the browser does next after a correct password (MASTER_PLAN §7.3). */
export type SignInOutcome =
  | { kind: 'session'; session: IssuedSession; recoveryCodes?: string[] | null }
  | { kind: 'mfa'; challenge: string; methods: MfaMethod[]; passkey: PasskeyOptions }
  | { kind: 'enroll'; challenge: string }
  | { kind: 'workspace'; challenge: string; workspaces: { slug: string; name: string }[] };

type StaffRow = typeof staffUsers.$inferSelect;
/** What was proved before the second step. Kept with the pending sign-in and shown in the device list. */
type FirstProof = 'pwd' | 'google';
const firstProof = (data: Record<string, unknown>): FirstProof => (data.first === 'google' ? 'google' : 'pwd');

/**
 * Staff and platform-owner sign-in: password → (workspace choice) → second factor or first
 * enrolment → session. Every step after the password is a short-lived single-use challenge,
 * so a half-signed-in browser holds no session at all.
 */
@Injectable()
export class SignInService {
  private readonly logger = new Logger(SignInService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
    private readonly guesses: GuessesService,
    private readonly notices: AccountNoticesService,
  ) {}

  // ----------------------------------------------------------------- staff

  /**
   * With a workspace (tenant host or slug) this checks that one. Without, it is email-first:
   * every workspace where this email has an account and the password matches. The list is
   * only revealed after a correct password, so it can't be used to find out where someone works.
   */
  async staff(tenant: PublicTenant | null, email: string, password: string): Promise<SignInOutcome> {
    const lower = email.toLowerCase();
    const candidates = await this.db.asSystem((tx) =>
      tx
        .select({ user: staffUsers, slug: tenants.slug, name: tenants.name })
        .from(staffUsers)
        .innerJoin(tenants, eq(tenants.id, staffUsers.tenantId))
        .where(
          and(
            sql`lower(${staffUsers.email}) = ${lower}`,
            isNull(tenants.deletedAt),
            ne(tenants.status, 'cancelled'),
            tenant ? eq(staffUsers.tenantId, tenant.id) : undefined,
          ),
        )
        .orderBy(tenants.name)
        .limit(MAX_WORKSPACES),
    );

    // Counted for the email alone, whichever workspace was named and whether or not it exists.
    const name: GuessedAccount = { kind: 'staff', name: lower };
    const guess = await this.guesses.take(name, { type: 'staff', ids: candidates.map((c) => c.user.id) });
    const incorrect = () => unauthorized('Incorrect email or password', 'INVALID_CREDENTIALS');
    if (!guess.allowed || candidates.length === 0) {
      await verifyPassword(null, password);
      await this.audit.record({
        action: guess.allowed ? 'security.login_failed' : 'security.login_blocked',
        targetType: 'staff_user',
        targetId: candidates.length === 1 ? candidates[0].user.id : undefined,
        tenantId: tenant?.id ?? null,
        scope: tenant ? 'tenant' : 'platform',
        metadata: { email: lower, ...(candidates.length ? { reason: 'locked' } : { unknownUser: true }) },
      });
      throw incorrect();
    }

    let matched: typeof candidates = [];
    for (const c of candidates) if (await verifyPassword(c.user.passwordHash, password)) matched.push(c);
    // The right password for one workspace is not a wrong guess at the others.
    if (matched.length === 0) {
      for (const c of candidates) await this.staffFailure(c.user, lower, guess.last);
      if (guess.last) void this.notices.guessing({ type: 'staff', id: candidates[0].user.id, tenantId: candidates[0].user.tenantId });
      throw incorrect();
    }
    // An account still waiting for its email check only comes up when there is nothing else to open.
    const ready = matched.filter((c) => c.user.emailVerifiedAt);
    // Anyone can sign up with someone else's email: such an account must not hand out new guesses at the real one.
    if (ready.length) {
      matched = ready;
      await this.guesses.forgive(name);
    }
    return this.openWorkspaces(matched, 'pwd');
  }

  /** Google vouched for these accounts (auth/google). Everything after that is as with a password. */
  async staffWithGoogle(staffIds: string[]): Promise<SignInOutcome | null> {
    const found = staffIds.length
      ? await this.db.asSystem((tx) =>
          tx
            .select({ user: staffUsers, slug: tenants.slug, name: tenants.name })
            .from(staffUsers)
            .innerJoin(tenants, eq(tenants.id, staffUsers.tenantId))
            .where(and(inArray(staffUsers.id, staffIds), isNull(tenants.deletedAt), ne(tenants.status, 'cancelled')))
            .orderBy(tenants.name)
            .limit(MAX_WORKSPACES),
        )
      : [];
    if (!found.length) return null;
    const open = found.filter((c) => c.user.status === 'active');
    return this.openWorkspaces(open.length ? open : found, 'google');
  }

  private async openWorkspaces(matched: { user: StaffRow; slug: string; name: string }[], first: FirstProof): Promise<SignInOutcome> {
    if (matched.length === 1) return this.continueStaff(matched[0].user, first);
    const challenge = await this.mfa.createChallenge(
      { type: 'staff', id: matched[0].user.id, tenantId: null },
      'workspace',
      { candidates: matched.map((m) => ({ tenantId: m.user.tenantId, staffId: m.user.id, slug: m.slug })), first },
      600,
    );
    return { kind: 'workspace', challenge, workspaces: matched.map((m) => ({ slug: m.slug, name: m.name })) };
  }

  async chooseWorkspace(token: string, slug: string): Promise<SignInOutcome> {
    const ch = await this.mfa.attemptChallenge(token, 'workspace');
    const list = (ch.data.candidates ?? []) as { tenantId: string; staffId: string; slug: string }[];
    const pick = list.find((c) => c.slug === slug);
    if (!pick) throw forbidden('Choose one of the workspaces listed', 'WORKSPACE_NOT_ALLOWED');
    if (!(await this.mfa.consumeChallenge(ch.id))) throw unauthorized('This sign-in expired. Start again.', 'CHALLENGE_EXPIRED');
    const [user] = await this.db.withTenant(pick.tenantId, (tx) => tx.select().from(staffUsers).where(eq(staffUsers.id, pick.staffId)).limit(1));
    if (!user) throw unauthorized('This sign-in expired. Start again.', 'CHALLENGE_EXPIRED');
    return this.continueStaff(user, firstProof(ch.data));
  }

  private async continueStaff(user: StaffRow, first: FirstProof): Promise<SignInOutcome> {
    if (user.status === 'suspended') throw forbidden('Your account is suspended', 'ACCOUNT_SUSPENDED');
    if (user.status !== 'active') throw forbidden('Accept your invitation first', 'INVITE_PENDING');
    if (!user.emailVerifiedAt) throw forbidden('Verify your email address to continue', 'EMAIL_NOT_VERIFIED');
    const who: MfaSubject = { type: 'staff', id: user.id, tenantId: user.tenantId };
    // Only wrong codes lock an account, and whoever got here has the password: nothing is given away.
    await this.assertNotLocked(who);
    return this.secondStep(who, user.mfaGraceUntil, first);
  }

  private async staffFailure(user: StaffRow, email: string, locked: boolean) {
    await this.audit.record({
      action: locked ? 'security.account_locked' : 'security.login_failed',
      targetType: 'staff_user',
      targetId: user.id,
      tenantId: user.tenantId,
      scope: 'tenant',
      metadata: { email },
    });
  }

  // ----------------------------------------------------------------- platform owners

  async platform(email: string, password: string): Promise<SignInOutcome> {
    const lower = email.toLowerCase();
    const [user] = await this.db.asSystem((tx) => tx.select().from(platformUsers).where(sql`lower(${platformUsers.email}) = ${lower}`).limit(1));
    const name: GuessedAccount = { kind: 'platform', name: lower };
    const guess = await this.guesses.take(name, { type: 'platform_owner', ids: user ? [user.id] : [] });
    const ok = await verifyPassword(guess.allowed ? user?.passwordHash : null, password);
    if (!user || !ok) {
      await this.audit.record({
        action: !guess.allowed ? 'security.login_blocked' : user && guess.last ? 'security.account_locked' : 'security.login_failed',
        targetType: 'platform_user',
        targetId: user?.id,
        scope: 'platform',
        metadata: { email: lower, ...(user ? {} : { unknownUser: true }) },
      });
      if (user && guess.allowed && guess.last) void this.notices.guessing({ type: 'platform_owner', id: user.id, tenantId: null });
      throw unauthorized('Incorrect email or password', 'INVALID_CREDENTIALS');
    }
    await this.guesses.forgive(name);
    if (user.status !== 'active') throw forbidden('Account disabled', 'ACCOUNT_DISABLED');
    await this.assertNotLocked({ type: 'platform_owner', id: user.id, tenantId: null });
    return this.secondStep({ type: 'platform_owner', id: user.id, tenantId: null }, user.mfaGraceUntil);
  }

  /** Accepting an invitation proves the email, not a second factor: the same rules apply after. */
  afterInvite(who: MfaSubject, first: FirstProof = 'pwd'): Promise<SignInOutcome> {
    return this.secondStep(who, null, first);
  }

  // ----------------------------------------------------------------- second factor

  /**
   * Enrolled → ask for the factor. Required but not enrolled → staff get a grace period
   * (counted from the first sign-in that needed it), then must enrol to get in; platform
   * owners and ISP owners must enrol straight away.
   */
  private async secondStep(who: MfaSubject, graceUntil: Date | null, first: FirstProof = 'pwd'): Promise<SignInOutcome> {
    const status = await this.mfa.status(who);
    if (status.enrolled) {
      const challenge = await this.mfa.createChallenge(who, 'mfa', { first });
      const methods: MfaMethod[] = [];
      if (status.passkeys > 0) methods.push('passkey');
      if (status.totp > 0) methods.push('totp');
      if (status.recoveryCodesLeft > 0) methods.push('recovery');
      const passkey = status.passkeys > 0 && currentStore()?.origin ? await this.mfa.passkeyAuthOptions(who).catch(() => null) : null;
      return { kind: 'mfa', challenge, methods, passkey };
    }
    if (status.required) {
      if (who.type === 'platform_owner' || (await this.mfa.isIspOwner(who))) return { kind: 'enroll', challenge: await this.mfa.createChallenge(who, 'enroll', { first }, 1800) };
      if (!graceUntil) {
        graceUntil = new Date(Date.now() + MFA_GRACE_DAYS * 86_400_000);
        await this.db.withTenant(who.tenantId!, (tx) =>
          tx.update(staffUsers).set({ mfaGraceUntil: graceUntil }).where(and(eq(staffUsers.id, who.id), isNull(staffUsers.mfaGraceUntil))),
        );
      } else if (graceUntil <= new Date()) {
        return { kind: 'enroll', challenge: await this.mfa.createChallenge(who, 'enroll', { first }, 1800) };
      }
    }
    return { kind: 'session', session: await this.finish(who, { methods: [first] }) };
  }

  async passkeyOptions(token: string) {
    const ch = await this.mfa.getChallenge(token, 'mfa');
    return this.mfa.passkeyAuthOptions(ch.subject);
  }

  async verifyMfa(token: string, proof: MfaProof): Promise<SignInOutcome> {
    const ch = await this.mfa.attemptChallenge(token, 'mfa');
    await this.assertNotLocked(ch.subject);
    let method: MfaMethod;
    try {
      method = await this.mfa.verify(ch.subject, proof);
    } catch (err) {
      // Counts toward the account lock, like a wrong password: whoever knows the password must
      // not be able to try codes by starting the sign-in over and over.
      if (await this.withUser(ch.subject, (tx, table) => this.recordFailure(tx, table, ch.subject.id, 0))) void this.notices.codeGuessing(ch.subject);
      await this.audit.record({
        action: 'security.mfa_failed',
        targetType: this.targetType(ch.subject),
        targetId: ch.subject.id,
        tenantId: ch.subject.tenantId,
        scope: ch.subject.tenantId ? 'tenant' : 'platform',
        metadata: { method: proof.method },
      });
      throw err;
    }
    if (!(await this.mfa.consumeChallenge(ch.id))) throw unauthorized('This sign-in expired. Start again.', 'CHALLENGE_EXPIRED');
    if (method === 'recovery') await this.recoveryCodeUsed(ch.subject);
    const now = new Date();
    // A factor entered seconds ago also counts as a step-up for the next five minutes.
    return { kind: 'session', session: await this.finish(ch.subject, { mfaAt: now, stepUpAt: now, methods: [firstProof(ch.data), method] }) };
  }

  // ----------------------------------------------------------------- enrolment during sign-in

  async enrollTotpStart(token: string) {
    const ch = await this.mfa.getChallenge(token, 'enroll');
    const { account, issuer } = await this.labels(ch.subject);
    return this.mfa.startTotp(ch.subject, account, issuer);
  }

  async enrollTotpConfirm(token: string, factorId: string, code: string): Promise<SignInOutcome> {
    const ch = await this.mfa.attemptChallenge(token, 'enroll');
    const { recoveryCodes: codes } = await this.mfa.confirmTotp(ch.subject, factorId, code);
    return this.finishEnrolment(ch, 'totp', codes);
  }

  async enrollPasskeyOptions(token: string) {
    const ch = await this.mfa.getChallenge(token, 'enroll');
    const { account, name } = await this.labels(ch.subject);
    return this.mfa.passkeyRegistrationOptions(ch.subject, account, name);
  }

  async enrollPasskeyVerify(token: string, challengeId: string, response: RegistrationResponseJSON, label?: string): Promise<SignInOutcome> {
    const ch = await this.mfa.attemptChallenge(token, 'enroll');
    const { recoveryCodes: codes } = await this.mfa.verifyPasskeyRegistration(ch.subject, challengeId, response, label);
    return this.finishEnrolment(ch, 'passkey', codes);
  }

  private async finishEnrolment(ch: { id: string; subject: MfaSubject; data: Record<string, unknown> }, method: MfaMethod, recoveryCodes: string[] | null): Promise<SignInOutcome> {
    if (!(await this.mfa.consumeChallenge(ch.id))) throw unauthorized('This sign-in expired. Start again.', 'CHALLENGE_EXPIRED');
    await this.audit.record({
      action: 'security.mfa_enrolled',
      targetType: this.targetType(ch.subject),
      targetId: ch.subject.id,
      tenantId: ch.subject.tenantId,
      scope: ch.subject.tenantId ? 'tenant' : 'platform',
      metadata: { method },
    });
    void this.notices.changed(ch.subject, 'two_step_added');
    const now = new Date();
    return { kind: 'session', session: await this.finish(ch.subject, { mfaAt: now, stepUpAt: now, methods: [firstProof(ch.data), method] }), recoveryCodes };
  }

  // ----------------------------------------------------------------- helpers

  private withUser<T>(who: MfaSubject, fn: (tx: Tx, table: typeof staffUsers | typeof platformUsers) => Promise<T>): Promise<T> {
    return who.type === 'staff' ? this.db.withTenant(who.tenantId!, (tx) => fn(tx, staffUsers)) : this.db.asSystem((tx) => fn(tx, platformUsers));
  }

  private async assertNotLocked(who: MfaSubject): Promise<void> {
    const [u] = await this.withUser(who, (tx, table) => tx.select({ lockedUntil: table.lockedUntil }).from(table).where(eq(table.id, who.id)).limit(1));
    if (u?.lockedUntil && u.lockedUntil > new Date()) throw tooMany('Too many wrong codes. Wait 15 minutes, then sign in again.', Math.ceil((u.lockedUntil.getTime() - Date.now()) / 1000));
  }

  /** Issues the session, records the sign-in and warns the person about a new browser. */
  private async finish(who: MfaSubject, proof: SessionProof): Promise<IssuedSession> {
    const session = await this.sessions.issue(who.type, who.id, who.tenantId, undefined, proof);
    // Failures are forgiven only here, after every factor was right.
    await this.withUser(who, (tx, table) => tx.update(table).set({ lastLoginAt: new Date(), failedLoginCount: 0, lockedUntil: null }).where(eq(table.id, who.id)));
    await this.audit.record({
      action: 'security.login',
      targetType: this.targetType(who),
      targetId: who.id,
      tenantId: who.tenantId,
      scope: who.tenantId ? 'tenant' : 'platform',
      metadata: { methods: proof.methods ?? [] },
    });
    await this.alertNewDevice(who, session).catch((err) => this.logger.warn({ err }, 'New-device alert failed'));
    return session;
  }

  private async alertNewDevice(who: MfaSubject, session: IssuedSession) {
    const store = currentStore();
    const sid = session.sessionId;
    if ( !(await this.sessions.isNewDevice(who.type, who.id, store?.userAgent, sid))) return;
    const { account, workspace } = await this.labels(who);
    const when = new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' });
    await this.messaging.queueEmail(
      {
        to: account,
        subject: `New sign-in to ${workspace}`,
        text:
          `Your NetPort account (${workspace}) was just signed in to from a browser we haven't seen before.\n\n` +
          `Device: ${describeDevice(store?.userAgent)}\nIP address: ${store?.ip ?? 'unknown'}\nTime: ${when} (Nairobi)\n\n` +
          `If this was you, there's nothing to do.\n\nIf it wasn't, change your password now and open Account security to sign out every other device.`,
      },
      `new-device:${sid}`,
      { tenantId: who.tenantId, messageClass: 'staff', brand: 'netport', urgent: true },
    );
  }

  private async recoveryCodeUsed(who: MfaSubject) {
    const status = await this.mfa.status(who);
    const { account, workspace } = await this.labels(who);
    await this.audit.record({
      action: 'security.recovery_code_used',
      targetType: this.targetType(who),
      targetId: who.id,
      tenantId: who.tenantId,
      scope: who.tenantId ? 'tenant' : 'platform',
      metadata: { left: status.recoveryCodesLeft },
    });
    await this.messaging
      .queueEmail(
        {
          to: account,
          subject: `A recovery code was used for ${workspace}`,
          text:
            `Someone signed in to your NetPort account with a recovery code. You have ${status.recoveryCodesLeft} left.\n\n` +
            `If this wasn't you, change your password and sign out every other device from Account security.`,
        },
        undefined,
        { tenantId: who.tenantId, messageClass: 'staff', brand: 'netport', urgent: true },
      )
      .catch(() => undefined);
  }

  private async labels(who: MfaSubject): Promise<{ account: string; name: string; issuer: string; workspace: string }> {
    if (who.type === 'platform_owner') {
      const [u] = await this.db.asSystem((tx) => tx.select({ email: platformUsers.email, name: platformUsers.fullName }).from(platformUsers).where(eq(platformUsers.id, who.id)));
      return { account: u.email, name: u.name, issuer: 'NetPort Platform', workspace: 'NetPort Platform' };
    }
    const [u] = await this.db.withTenant(who.tenantId!, (tx) =>
      tx
        .select({ email: staffUsers.email, name: staffUsers.fullName, workspace: tenants.name })
        .from(staffUsers)
        .innerJoin(tenants, eq(tenants.id, staffUsers.tenantId))
        .where(eq(staffUsers.id, who.id)),
    );
    return { account: u.email ?? u.name, name: u.name, issuer: `NetPort (${u.workspace})`, workspace: u.workspace };
  }

  private targetType(who: MfaSubject) {
    return who.type === 'staff' ? 'staff_user' : 'platform_user';
  }

  /** Returns true when this failure triggered a lockout. */
  private async recordFailure(tx: Tx, table: typeof staffUsers | typeof platformUsers, id: string, previous: number): Promise<boolean> {
    // Counted in the database: guesses sent at the same moment must each count.
    const [row] = await tx
      .update(table)
      .set({
        failedLoginCount: sql`${table.failedLoginCount} + 1`,
        lockedUntil: sql`case when ${table.failedLoginCount} + 1 >= ${LOCK_AFTER_FAILURES} then now() + make_interval(mins => ${LOCK_MINUTES}) end`,
      })
      .where(eq(table.id, id))
      .returning({ count: table.failedLoginCount });
    return (row?.count ?? previous + 1) >= LOCK_AFTER_FAILURES;
  }
}

export type { AuthenticationResponseJSON, RegistrationResponseJSON };
