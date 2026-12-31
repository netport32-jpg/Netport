import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Req, UnauthorizedException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { and, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { Audit, CurrentStaff, Principals, Public, RequirePermissions } from '../common/decorators';
import { notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { zBody, zEmail } from '../common/zod.pipe';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { customers } from '../database/schema';
import { BLOCK_TEXT, EmailGuardService } from './email-guard.service';
import { verifyResendSignature } from './resend-signature';

/** Only what we use; other fields and other events are ignored. */
const resendEvent = z.object({
  type: z.string().max(60),
  created_at: z.string().max(40).optional(),
  data: z.object({
    email_id: z.string().max(100).optional(),
    to: z.array(z.string().max(320)).max(50),
    bounce: z.object({ type: z.string().max(40).optional() }).optional(),
    // An object in the documentation; an unknown shape must not stop the report itself.
    tags: z.record(z.string(), z.string()).optional().catch(undefined),
  }),
});

/** Bounce and spam reports from Resend. Signed; without a configured secret everything is refused. */
@SkipThrottle()
@Public()
@Controller('webhooks/resend')
export class ResendWebhookController {
  constructor(private readonly guard: EmailGuardService) {}

  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('svix-id') id?: string,
    @Headers('svix-timestamp') timestamp?: string,
    @Headers('svix-signature') signature?: string,
  ) {
    if (!verifyResendSignature(req.rawBody, { id, timestamp, signature }, env.RESEND_WEBHOOK_SECRET)) throw new UnauthorizedException();
    const e = resendEvent.safeParse(req.body);
    // Signed, but not about an email we sent: asking for it again would not change it.
    if (!e.success) return { received: true };
    const { type, created_at, data } = e.data;
    const at = new Date(created_at ?? NaN);
    await this.guard.record({ type, at: Number.isNaN(at.getTime()) ? new Date() : at, emailId: data.email_id, to: data.to, tenantId: data.tags?.tenant, bounceType: data.bounce?.type });
    return { received: true };
  }
}

@Controller('customers')
export class CustomerEmailController {
  constructor(
    private readonly db: DatabaseService,
    private readonly guard: EmailGuardService,
  ) {}

  /** Whether mail reaches this customer. It follows the address: a corrected one starts clean. */
  @RequirePermissions('customers.search')
  @Get(':id/email-status')
  async status(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    const [c] = await this.db.tx((tx) => tx.select({ email: customers.email }).from(customers).where(and(eq(customers.id, id), isNull(customers.deletedAt))));
    if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    const block = c.email ? await this.guard.blocked(s.tenantId, c.email) : null;
    return { problem: block ? { reason: block.reason, message: BLOCK_TEXT[block.reason], since: block.at.toISOString() } : null };
  }
}

@Principals('platform_owner')
@Controller('platform/email')
export class PlatformEmailController {
  constructor(private readonly guard: EmailGuardService) {}

  /** After the address was also taken off the list at Resend; otherwise the next report blocks it again. */
  @Audit('platform.email_unblock', 'email_suppression')
  @Post('unblock')
  @HttpCode(200)
  unblock(@Body(zBody(z.object({ email: zEmail }).strict())) b: { email: string }) {
    return this.guard.unblock(b.email);
  }
}
