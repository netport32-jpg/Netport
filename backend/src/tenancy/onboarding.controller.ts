import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { env } from '../config/env';
import { Public } from '../common/decorators';
import { forbidden } from '../common/errors';
import { zBody, zEmail, zPassword, zPhone, zSlug } from '../common/zod.pipe';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import { CaptchaService } from '../auth/captcha.service';
import { assertGoodPassword, STAFF_MIN } from '../auth/password-rules';
import { hashPassword } from '../auth/passwords';
import { AuditService } from '../audit/audit.service';
import { ProvisioningService } from './provisioning.service';

const signupSchema = z
  .object({
    companyName: z.string().trim().min(2).max(80),
    slug: zSlug,
    ownerName: z.string().trim().min(2).max(80),
    ownerEmail: zEmail,
    ownerPhone: zPhone,
    password: zPassword,
    country: z.string().trim().length(2).toUpperCase().default('KE'),
    captchaToken: z.string().trim().min(1).max(2048).optional(),
    acceptTerms: z.literal(true, { message: 'You must accept the terms' }),
  })
  .strict();

import { portalUrlFor } from './portal-url';

export { portalUrlFor };

@Controller('onboarding')
export class OnboardingController {
  constructor(
    private readonly provisioning: ProvisioningService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly captcha: CaptchaService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('slug-availability')
  async slugAvailability(@Query('slug') raw: string) {
    const parsed = zSlug.safeParse(raw ?? '');
    if (!parsed.success) return { slug: raw, available: false, reason: parsed.error.issues[0]?.message };
    return { slug: parsed.data, available: await this.provisioning.isSlugAvailable(parsed.data) };
  }

  /** Public ISP self-signup. Creates a trial tenant; the owner must verify their email before signing in. */
  @Public()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('signup')
  async signup(@Req() req: Request, @Body(zBody(signupSchema)) body: z.infer<typeof signupSchema>) {
    if (!env.SIGNUP_ENABLED) throw forbidden('Self-service signup is currently closed', 'SIGNUP_CLOSED');
    await assertGoodPassword(body.password, STAFF_MIN);
    await this.captcha.verify(req, body.captchaToken, 'signup');
    const result = await this.provisioning.provision({
      name: body.companyName,
      slug: body.slug,
      ownerName: body.ownerName,
      ownerEmail: body.ownerEmail,
      ownerPhone: body.ownerPhone,
      country: body.country,
      ownerPasswordHash: await hashPassword(body.password),
    });
    await this.auth.sendEmailVerification(result.tenantId, result.ownerStaffId, body.ownerEmail, body.companyName);
    await this.audit.record({
      action: 'tenant.signup',
      targetType: 'tenant',
      targetId: result.tenantId,
      tenantId: result.tenantId,
      scope: 'platform',
      metadata: { slug: body.slug },
    });
    return {
      tenantId: result.tenantId,
      slug: result.slug,
      status: 'trial',
      portalUrl: portalUrlFor(result.slug),
      verificationRequired: true,
    };
  }
}
