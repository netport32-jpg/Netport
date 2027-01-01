import { Body, Controller, Get, HttpCode, HttpException, Param, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ClientThrottle } from '../common/throttle/client-throttle';
import type { Request, Response } from 'express';
import { REFRESH_COOKIE, dropSessionCookie, respondWithRenewal, respondWithSession } from './session.cookie';
import { z } from 'zod';
import { CurrentPrincipal, Principals, Public } from '../common/decorators';
import type { Principal } from '../common/principal';
import { zBody, zEmail, zPassword, zSlug } from '../common/zod.pipe';
import { badRequest, forbidden } from '../common/errors';
import { assertStepUp } from '../common/step-up';
import { corsOriginCheck } from '../app.setup';
import { TenantResolver } from '../tenancy/tenant-resolver.service';
import { AuthService } from './auth.service';
import { steadyAnswer } from './otp.service';
import { CaptchaService } from './captcha.service';
import { TRIES_BEFORE_ROBOT_CHECK } from './guesses.service';
import { MfaService } from './mfa/mfa.service';
import { SessionService, type IssuedSession, type SessionPayload } from './session.service';
import { SignInService } from './sign-in.service';
import { respondWithOutcome } from './sign-in.response';

export { REFRESH_COOKIE, cookieOptions, respondWithSession } from './session.cookie';

/** The session itself is over. Anything else (a fault, a renewal in another tab) must leave the cookie alone. */
const SESSION_OVER = new Set(['INVALID_REFRESH_TOKEN', 'SESSION_REVOKED', 'SESSION_EXPIRED', 'SESSION_IDLE', 'SESSION_TOO_LONG', 'ACCOUNT_DISABLED', 'ACCOUNT_SUSPENDED']);
const errorCode = (err: unknown) => (err instanceof HttpException ? (err.getResponse() as { error?: string }).error : undefined);

const captchaToken = z.string().trim().min(1).max(2048).optional();
const otpRequestSchema = z.object({ identifier: z.string().trim().min(4).max(120), captchaToken }).strict();
const otpVerifySchema = z
  .object({ identifier: z.string().trim().min(4).max(120), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') })
  .strict();
const subscriberLoginSchema = z
  .object({ identifier: z.string().trim().min(4).max(120), password: z.string().min(1).max(128), captchaToken })
  .strict();
const subscriberForgotSchema = z.object({ identifier: z.string().trim().min(4).max(120) }).strict();
const setPasswordSchema = z.object({ token: z.string().min(20).max(200), password: zPassword }).strict();
const staffLoginSchema = z
  .object({
    email: zEmail,
    password: z.string().min(1).max(128),
    tenantSlug: zSlug.optional(),
    captchaToken,
  })
  .strict();
const platformLoginSchema = z
  .object({ email: zEmail, password: z.string().min(1).max(128), captchaToken })
  .strict();
const acceptInviteSchema = z
  .object({ token: z.string().min(20).max(200), password: zPassword, fullName: z.string().trim().min(2).max(80).optional() })
  .strict();
const forgotSchema = z
  .object({ email: zEmail, principal: z.enum(['staff', 'platform_owner']), tenantSlug: zSlug.optional() })
  .strict();
const resetSchema = z.object({ token: z.string().min(20).max(200), password: zPassword }).strict();
const changeSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: zPassword }).strict();
const tokenSchema = z.object({ token: z.string().min(20).max(200) }).strict();
const resendSchema = z.object({ email: zEmail, tenantSlug: zSlug.optional() }).strict();

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly captcha: CaptchaService,
    private readonly sessions: SessionService,
    private readonly tenants: TenantResolver,
    private readonly signIn: SignInService,
    private readonly mfa: MfaService,
  ) {}

  /**
   * Renewal and sign-out act on a cookie alone, and ISPs' own addresses need that cookie to travel
   * between sites. So a page on any other site is refused. Browsers always name the page.
   */
  private assertOurPage(req: Request): void {
    if (!corsOriginCheck(req.header('origin'))) throw forbidden('Open this page from your NetPort address', 'ORIGIN_NOT_ALLOWED');
  }

  private respond(res: Response, issued: IssuedSession): SessionPayload {
    return respondWithSession(res, issued);
  }

  private async tenantFrom(req: Request, slug?: string) {
    if (slug) {
      const t = await this.tenants.bySlug(slug);
      if (!t || t.status === 'cancelled') throw badRequest('TENANT_NOT_FOUND', 'No ISP workspace with that ID');
      return t;
    }
    return this.tenants.require(req);
  }

  /** The workspace asked for by slug or host; null when none is named, undefined when it does not exist. */
  private async namedWorkspace(req: Request, slug?: string) {
    return (slug ? this.tenantFrom(req, slug) : this.tenants.optional(req)).catch(() => undefined);
  }

  // ---------------- Subscribers ----------------

  @Public()
  @ClientThrottle(10, 200)
  @Post('subscriber/login')
  @HttpCode(200)
  async subscriberLogin(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(zBody(subscriberLoginSchema)) body: z.infer<typeof subscriberLoginSchema>,
  ) {
    const tenant = await this.tenants.require(req);
    if ((await this.auth.customerWrongTries(tenant.id, body.identifier)) >= TRIES_BEFORE_ROBOT_CHECK) await this.captcha.verify(req, body.captchaToken, 'customer-login');
    return this.respond(res, await this.auth.subscriberLogin(tenant, body.identifier, body.password));
  }

  @Public()
  @ClientThrottle(5, 60)
  @Post('subscriber/forgot-password')
  @HttpCode(200)
  async subscriberForgot(
    @Req() req: Request,
    @Body(zBody(subscriberForgotSchema)) body: z.infer<typeof subscriberForgotSchema>,
  ) {
    const tenant = await this.tenants.require(req);
    return this.auth.subscriberForgotPassword(tenant, body.identifier);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('subscriber/reset-password')
  @HttpCode(200)
  async subscriberReset(@Body(zBody(resetSchema)) body: z.infer<typeof resetSchema>) {
    await this.auth.resetPassword(body.token, body.password);
    return { success: true };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('subscriber/set-password')
  @HttpCode(200)
  async subscriberSetPassword(
    @Res({ passthrough: true }) res: Response,
    @Body(zBody(setPasswordSchema)) body: z.infer<typeof setPasswordSchema>,
  ) {
    return this.respond(res, await this.auth.setSubscriberPassword(body.token, body.password));
  }

  @Public()
  @ClientThrottle(5, 60)
  @Post('otp/request')
  @HttpCode(200)
  async requestOtp(@Req() req: Request, @Body(zBody(otpRequestSchema)) body: z.infer<typeof otpRequestSchema>) {
    const tenant = await this.tenants.require(req);
    await this.captcha.verify(req, body.captchaToken, 'login-code');
    return this.auth.requestOtp(tenant, body.identifier);
  }

  @Public()
  @ClientThrottle(10, 200)
  @Post('otp/verify')
  @HttpCode(200)
  async verifyOtp(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(zBody(otpVerifySchema)) body: z.infer<typeof otpVerifySchema>,
  ) {
    const tenant = await this.tenants.require(req);
    return this.respond(res, await this.auth.verifyOtp(tenant, body.identifier, body.code));
  }

  // ---------------- Staff & platform owners ----------------

  /** Public: whether clients should show a captcha widget (Turnstile site key when enabled). */
  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('captcha')
  captchaConfig(@Req() req: Request) {
    return this.captcha.configFor(req.header('origin'));
  }

  @Public()
  @ClientThrottle(10, 40)
  @Post('staff/login')
  @HttpCode(200)
  async staffLogin(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(zBody(staffLoginSchema)) body: z.infer<typeof staffLoginSchema>,
  ) {
    await this.captcha.verify(req, body.captchaToken, 'staff-login');
    // Email-first (§7.3): with no workspace from the slug or the host, every workspace of this email is tried.
    const tenant = body.tenantSlug ? await this.tenantFrom(req, body.tenantSlug) : await this.tenants.optional(req);
    return respondWithOutcome(res, await this.signIn.staff(tenant, body.email, body.password));
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('platform/login')
  @HttpCode(200)
  async platformLogin(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(zBody(platformLoginSchema)) body: z.infer<typeof platformLoginSchema>,
  ) {
    await this.captcha.verify(req, body.captchaToken, 'platform-login');
    return respondWithOutcome(res, await this.signIn.platform(body.email, body.password));
  }

  // ---------------- Session lifecycle ----------------

  @Public()
  @ClientThrottle(30, 3_000)
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.assertOurPage(req);
    const token = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    try {
      return respondWithRenewal(res, await this.sessions.refresh(token, await this.tenants.slugOfOrigin(req.header('origin'))));
    } catch (err) {
      if (SESSION_OVER.has(errorCode(err) ?? '')) dropSessionCookie(res);
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.assertOurPage(req);
    const ended = await this.sessions.revokeByToken((req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE], await this.tenants.slugOfOrigin(req.header('origin')));
    if (ended) dropSessionCookie(res, true);
    return { success: true };
  }

  @Principals('platform_owner', 'staff', 'subscriber')
  @Get('me')
  me(@CurrentPrincipal() p: Principal) {
    if (p.type === 'staff' && p.support) {
      return { role: 'staff', user: { id: p.id, ispId: p.tenantId, fullName: p.name, email: p.email }, permissions: [...p.permissions].sort(), support: { ...p.support, expiresAt: p.support.expiresAt.toISOString() } };
    }
    return this.sessions.describe(p.type, p.id, p.type === 'platform_owner' ? null : p.tenantId);
  }

  // ---------------- Invites ----------------

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('invites/:token')
  describeInvite(@Param('token') token: string) {
    return this.auth.describeInvite(token);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('invites/accept')
  @HttpCode(200)
  async acceptInvite(@Res({ passthrough: true }) res: Response, @Body(zBody(acceptInviteSchema)) body: z.infer<typeof acceptInviteSchema>) {
    return respondWithOutcome(res, await this.auth.acceptInvite(body.token, body.password, body.fullName));
  }

  // ---------------- Passwords & email ----------------

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password/forgot')
  @HttpCode(200)
  async forgot(@Req() req: Request, @Body(zBody(forgotSchema)) body: z.infer<typeof forgotSchema>) {
    // Email-first, as at sign-in: without a workspace, every workspace of this email. A wrong one sends nothing.
    const tenant = body.principal === 'staff' ? await this.namedWorkspace(req, body.tenantSlug) : null;
    if (tenant !== undefined) await this.auth.forgotPassword({ email: body.email, principal: body.principal, tenant });
    else await steadyAnswer(undefined);
    return { success: true, message: 'If we find an account with that email, we send a reset link to it. Nothing after a few minutes? Ask your administrator or NetPort support.' };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password/reset')
  @HttpCode(200)
  async reset(@Body(zBody(resetSchema)) body: z.infer<typeof resetSchema>) {
    await this.auth.resetPassword(body.token, body.password);
    return { success: true };
  }

  @Principals('platform_owner', 'staff', 'subscriber')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password/change')
  @HttpCode(200)
  async change(@CurrentPrincipal() p: Principal, @Body(zBody(changeSchema)) body: z.infer<typeof changeSchema>) {
    if (p.type === 'reseller') throw forbidden();
    const tenantId = p.type === 'platform_owner' ? null : p.tenantId;
    // A session left open must not be enough to take the account over.
    if (p.type !== 'subscriber' && (await this.mfa.isEnrolled({ type: p.type, id: p.id, tenantId }))) assertStepUp(p);
    await this.auth.changePassword(p.type, p.id, tenantId, body.currentPassword, body.newPassword, p.sessionId);
    return { success: true };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('email/verify')
  @HttpCode(200)
  verifyEmail(@Body(zBody(tokenSchema)) body: z.infer<typeof tokenSchema>) {
    return this.auth.verifyEmail(body.token);
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('email/resend')
  @HttpCode(200)
  async resend(@Req() req: Request, @Body(zBody(resendSchema)) body: z.infer<typeof resendSchema>) {
    const tenant = await this.namedWorkspace(req, body.tenantSlug);
    if (tenant !== undefined) await this.auth.resendVerification(tenant, body.email);
    else await steadyAnswer(undefined);
    return { success: true };
  }
}
