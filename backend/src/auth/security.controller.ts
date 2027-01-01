import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { platformUsers, staffUsers, tenants } from '../database/schema';
import { CurrentPrincipal, Principals, Public, RequireStepUp } from '../common/decorators';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { badRequest, notFound } from '../common/errors';
import { assertStepUp } from '../common/step-up';
import { AuditService } from '../audit/audit.service';
import { verifyPassword } from './passwords';
import { respondWithOutcome } from './sign-in.response';
import { SignInService, type AuthenticationResponseJSON, type RegistrationResponseJSON } from './sign-in.service';
import { MfaService, type MfaProof, type MfaSubject } from './mfa/mfa.service';
import { AccountNoticesService } from './account-notices.service';
import { SessionService } from './session.service';

const challenge = z.string().min(20).max(200);
/** WebAuthn JSON is checked cryptographically by SimpleWebAuthn; here only its outline. */
const webauthnJson = z
  .object({ id: z.string().min(1).max(1024), rawId: z.string().min(1).max(1024), type: z.literal('public-key'), response: z.object({}).passthrough() })
  .passthrough();
const proofSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('totp'), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') }).strict(),
  z.object({ method: z.literal('recovery'), code: z.string().trim().min(8).max(24) }).strict(),
  z.object({ method: z.literal('passkey'), challengeId: z.string().uuid(), response: webauthnJson }).strict(),
]);
const verifySchema = z.object({ challenge, proof: proofSchema }).strict();
const workspaceSchema = z.object({ challenge, tenantSlug: z.string().trim().toLowerCase().min(2).max(40) }).strict();
const challengeOnly = z.object({ challenge }).strict();
const totpConfirmSchema = z.object({ factorId: z.string().uuid(), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code'), label: z.string().trim().max(60).optional() }).strict();
const passkeyVerifySchema = z.object({ challengeId: z.string().uuid(), response: webauthnJson, label: z.string().trim().max(60).optional() }).strict();
const enrollStartSchema = z.object({ password: z.string().min(1).max(128).optional() }).strict();
/** How long ago the person last used the page: the web app reports at most once a minute, so it says when. */
const activitySchema = z.object({ ago: z.number().int().min(0).max(3600) }).strict();
const labelSchema = z.object({ label: z.string().trim().min(1).max(60) }).strict();
/** Landing pages a staff member may pick (MASTER_PLAN §7.2); null = from their role. */
// '/admin/money' is the old name of the Finance page, kept so saved choices stay valid.
export const HOME_ROUTES = ['/admin', '/admin/queue', '/admin/finance', '/admin/money', '/admin/network', '/admin/campaigns', '/admin/tickets'] as const;
const preferencesSchema = z.object({ homeRoute: z.enum(HOME_ROUTES).nullable() }).strict();

type Me = StaffPrincipal | PlatformOwnerPrincipal;

function subjectOf(p: Me): MfaSubject {
  return { type: p.type, id: p.id, tenantId: p.type === 'staff' ? p.tenantId : null };
}

function toProof(p: z.infer<typeof proofSchema>): MfaProof {
  return p.method === 'passkey' ? { method: 'passkey', challengeId: p.challengeId, response: p.response as unknown as AuthenticationResponseJSON } : p;
}

/**
 * Two-step sign-in (MASTER_PLAN §7.3): the steps after a correct password, the signed-in
 * management of authenticator apps / passkeys / recovery codes, step-up, and devices.
 */
@Controller('auth')
export class SecurityController {
  constructor(
    private readonly signIn: SignInService,
    private readonly mfa: MfaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly db: DatabaseService,
    private readonly notices: AccountNoticesService,
  ) {}

  // ----------------------------------------------------------------- sign-in steps (no session yet)

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/workspace')
  @HttpCode(200)
  async chooseWorkspace(@Res({ passthrough: true }) res: Response, @Body(zBody(workspaceSchema)) b: z.infer<typeof workspaceSchema>) {
    return respondWithOutcome(res, await this.signIn.chooseWorkspace(b.challenge, b.tenantSlug));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/mfa')
  @HttpCode(200)
  async verifyMfa(@Res({ passthrough: true }) res: Response, @Body(zBody(verifySchema)) b: z.infer<typeof verifySchema>) {
    return respondWithOutcome(res, await this.signIn.verifyMfa(b.challenge, toProof(b.proof)));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/mfa/passkey-options')
  @HttpCode(200)
  async loginPasskeyOptions(@Body(zBody(challengeOnly)) b: z.infer<typeof challengeOnly>) {
    const opts = await this.signIn.passkeyOptions(b.challenge);
    if (!opts) throw notFound('Passkey for this site', 'PASSKEY_NONE');
    return opts;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/enroll/totp')
  @HttpCode(200)
  enrollTotp(@Body(zBody(challengeOnly)) b: z.infer<typeof challengeOnly>) {
    return this.signIn.enrollTotpStart(b.challenge);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/enroll/totp/confirm')
  @HttpCode(200)
  async enrollTotpConfirm(@Res({ passthrough: true }) res: Response, @Body(zBody(totpConfirmSchema.extend({ challenge }))) b: z.infer<typeof totpConfirmSchema> & { challenge: string }) {
    return respondWithOutcome(res, await this.signIn.enrollTotpConfirm(b.challenge, b.factorId, b.code));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/enroll/passkey/options')
  @HttpCode(200)
  enrollPasskeyOptions(@Body(zBody(challengeOnly)) b: z.infer<typeof challengeOnly>) {
    return this.signIn.enrollPasskeyOptions(b.challenge);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/enroll/passkey')
  @HttpCode(200)
  async enrollPasskey(@Res({ passthrough: true }) res: Response, @Body(zBody(passkeyVerifySchema.extend({ challenge }))) b: z.infer<typeof passkeyVerifySchema> & { challenge: string }) {
    return respondWithOutcome(
      res,
      await this.signIn.enrollPasskeyVerify(b.challenge, b.challengeId, b.response as unknown as RegistrationResponseJSON, b.label),
    );
  }

  // ----------------------------------------------------------------- signed in: two-step methods

  @Principals('staff', 'platform_owner')
  @Get('mfa')
  async status(@CurrentPrincipal() p: Me) {
    const who = subjectOf(p);
    const [status, factors] = await Promise.all([this.mfa.status(who), this.mfa.listFactors(who)]);
    return { ...status, factors };
  }

  /**
   * Adding a method. The first one needs the password (a borrowed session must not be able to
   * lock the owner out with its own authenticator); later ones need a step-up.
   */
  @Principals('staff', 'platform_owner')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/totp')
  @HttpCode(200)
  async startTotp(@CurrentPrincipal() p: Me, @Body(zBody(enrollStartSchema)) b: z.infer<typeof enrollStartSchema>) {
    await this.assertMayAdd(p, b.password);
    const { account, issuer } = await this.labels(p);
    return this.mfa.startTotp(subjectOf(p), account, issuer);
  }

  @Principals('staff', 'platform_owner')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/totp/confirm')
  @HttpCode(200)
  async confirmTotp(@CurrentPrincipal() p: Me, @Body(zBody(totpConfirmSchema)) b: z.infer<typeof totpConfirmSchema>) {
    const r = await this.mfa.confirmTotp(subjectOf(p), b.factorId, b.code, b.label);
    await this.added(p, 'totp');
    return r;
  }

  @Principals('staff', 'platform_owner')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/passkeys/options')
  @HttpCode(200)
  async passkeyOptions(@CurrentPrincipal() p: Me, @Body(zBody(enrollStartSchema)) b: z.infer<typeof enrollStartSchema>) {
    await this.assertMayAdd(p, b.password);
    const { account, name } = await this.labels(p);
    return this.mfa.passkeyRegistrationOptions(subjectOf(p), account, name);
  }

  @Principals('staff', 'platform_owner')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/passkeys')
  @HttpCode(200)
  async addPasskey(@CurrentPrincipal() p: Me, @Body(zBody(passkeyVerifySchema)) b: z.infer<typeof passkeyVerifySchema>) {
    const r = await this.mfa.verifyPasskeyRegistration(subjectOf(p), b.challengeId, b.response as unknown as RegistrationResponseJSON, b.label);
    await this.added(p, 'passkey');
    return r;
  }

  @Principals('staff', 'platform_owner')
  @Patch('mfa/factors/:id')
  async rename(@CurrentPrincipal() p: Me, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(labelSchema)) b: z.infer<typeof labelSchema>) {
    await this.mfa.renameFactor(subjectOf(p), id, b.label);
    return { success: true };
  }

  @Principals('staff', 'platform_owner')
  @RequireStepUp()
  @Delete('mfa/factors/:id')
  async remove(@CurrentPrincipal() p: Me, @Param('id', ParseUUIDPipe) id: string) {
    await this.mfa.removeFactor(subjectOf(p), id);
    await this.record(p, 'security.mfa_removed', { factorId: id });
    void this.notices.changed(subjectOf(p), 'two_step_removed');
    return { success: true };
  }

  @Principals('staff', 'platform_owner')
  @RequireStepUp()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('mfa/recovery-codes')
  @HttpCode(200)
  async recoveryCodes(@CurrentPrincipal() p: Me) {
    const codes = await this.mfa.regenerateRecoveryCodes(subjectOf(p));
    await this.record(p, 'security.recovery_codes_regenerated', {});
    void this.notices.changed(subjectOf(p), 'recovery_codes');
    return { recoveryCodes: codes };
  }

  // ----------------------------------------------------------------- step-up

  @Principals('staff', 'platform_owner')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('step-up/options')
  @HttpCode(200)
  async stepUpOptions(@CurrentPrincipal() p: Me) {
    const who = subjectOf(p);
    const status = await this.mfa.status(who);
    const methods = [...(status.passkeys ? ['passkey'] : []), ...(status.totp ? ['totp'] : []), ...(status.recoveryCodesLeft ? ['recovery'] : [])];
    const passkey = status.passkeys ? await this.mfa.passkeyAuthOptions(who).catch(() => null) : null;
    return { enrolled: status.enrolled, methods, passkey };
  }

  /** Re-enter a second factor; unlocks sensitive actions on this session for five minutes. */
  @Principals('staff', 'platform_owner')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('step-up')
  @HttpCode(200)
  async stepUp(@CurrentPrincipal() p: Me, @Body(zBody(proofSchema)) b: z.infer<typeof proofSchema>) {
    const who = subjectOf(p);
    try {
      const method = await this.mfa.verify(who, toProof(b));
      await this.sessions.markStepUp(p.sessionId);
      await this.record(p, 'security.step_up', { method });
      return { success: true, validForSeconds: 300 };
    } catch (err) {
      const ended = await this.sessions.recordStepUpFailure(p.sessionId);
      await this.record(p, ended ? 'security.session_ended_step_up' : 'security.step_up_failed', { method: b.method });
      throw err;
    }
  }

  // ----------------------------------------------------------------- automatic sign-out

  /** A person used the web app. The only thing that keeps a staff or platform sign-in open. */
  @Principals('staff', 'platform_owner')
  @Post('activity')
  @HttpCode(200)
  reportActivity(@CurrentPrincipal() p: Me, @Body(zBody(activitySchema)) b: z.infer<typeof activitySchema>) {
    return this.sessions.reportActivity(p.sessionId, b.ago);
  }

  /** How long is left. Asking does not count as activity. */
  @Principals('staff', 'platform_owner')
  @Get('activity')
  timeLeft(@CurrentPrincipal() p: Me) {
    return this.sessions.checkTimeLeft(p.sessionId);
  }

  // ----------------------------------------------------------------- devices

  @Principals('staff', 'platform_owner', 'subscriber', 'reseller')
  @Get('sessions')
  async listSessions(@CurrentPrincipal() p: { type: 'staff' | 'platform_owner' | 'subscriber' | 'reseller'; id: string; sessionId: string }) {
    return { data: await this.sessions.listActive(p.type, p.id, p.sessionId) };
  }

  @Principals('staff', 'platform_owner', 'subscriber', 'reseller')
  @Delete('sessions/:id')
  async revokeSession(@CurrentPrincipal() p: { type: 'staff' | 'platform_owner' | 'subscriber' | 'reseller'; id: string }, @Param('id', ParseUUIDPipe) id: string) {
    if (!(await this.sessions.revokeOwnFamily(p.type, p.id, id, 'signed_out_remotely'))) throw notFound('Session', 'SESSION_NOT_FOUND');
    return { success: true };
  }

  @Principals('staff', 'platform_owner', 'subscriber', 'reseller')
  @Post('sessions/revoke-others')
  @HttpCode(200)
  async revokeOthers(@CurrentPrincipal() p: { type: 'staff' | 'platform_owner' | 'subscriber' | 'reseller'; id: string; sessionId: string }) {
    return { revoked: await this.sessions.revokeOthers(p.type, p.id, p.sessionId) };
  }

  @Principals('staff')
  @Patch('preferences')
  async preferences(@CurrentPrincipal() p: StaffPrincipal, @Body(zBody(preferencesSchema)) b: z.infer<typeof preferencesSchema>) {
    await this.db.withTenant(p.tenantId, (tx) => tx.update(staffUsers).set({ homeRoute: b.homeRoute }).where(eq(staffUsers.id, p.id)));
    return { homeRoute: b.homeRoute };
  }

  // ----------------------------------------------------------------- helpers

  private async assertMayAdd(p: Me, password: string | undefined) {
    const who = subjectOf(p);
    if (await this.mfa.isEnrolled(who)) return assertStepUp(p);
    if (!password) throw badRequest('PASSWORD_REQUIRED', 'Enter your password to set up two-step sign-in');
    const [u] =
      p.type === 'staff'
        ? await this.db.withTenant(p.tenantId, (tx) => tx.select({ hash: staffUsers.passwordHash }).from(staffUsers).where(eq(staffUsers.id, p.id)).limit(1))
        : await this.db.asSystem((tx) => tx.select({ hash: platformUsers.passwordHash }).from(platformUsers).where(eq(platformUsers.id, p.id)).limit(1));
    if (!(await verifyPassword(u?.hash, password))) throw badRequest('INVALID_CREDENTIALS', 'Password is incorrect');
  }

  private async added(p: Me, method: string) {
    await this.record(p, 'security.mfa_enrolled', { method });
    void this.notices.changed(subjectOf(p), 'two_step_added');
    // Adding a factor is itself proof of one: count it as a step-up.
    await this.sessions.markStepUp(p.sessionId);
  }

  private async labels(p: Me) {
    if (p.type === 'platform_owner') return { account: p.email, name: p.name, issuer: 'NetPort Platform' };
    const [t] = await this.db.withTenant(p.tenantId, (tx) => tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, p.tenantId)).limit(1));
    return { account: p.email, name: p.name, issuer: `NetPort (${t?.name ?? 'workspace'})` };
  }

  private record(p: Me, action: string, metadata: Record<string, unknown>) {
    return this.audit.record({
      action,
      targetType: p.type === 'staff' ? 'staff_user' : 'platform_user',
      targetId: p.id,
      tenantId: p.type === 'staff' ? p.tenantId : null,
      scope: p.type === 'staff' ? 'tenant' : 'platform',
      metadata,
    });
  }
}
