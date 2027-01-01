import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { CurrentStaff, RequireAnyPermission, RequirePermissions, RequireStepUp } from '../../common/decorators';
import type { StaffPrincipal } from '../../common/principal';
import { zBody } from '../../common/zod.pipe';
import { CustomerControlService } from './customer-control.service';
import { CreditService } from './credit.service';
import { MAX_EXTEND_DAYS } from './extensions';

const reason = z.enum(['goodwill', 'outage', 'promo', 'correction']);
const extendSchema = z.union([
  z
    .object({
      amount: z.number().int().min(1).max(MAX_EXTEND_DAYS * 24),
      unit: z.enum(['hours', 'days']),
      reason,
      note: z.string().trim().max(300).optional(),
    })
    .strict(),
  z
    .object({ until: z.coerce.date(), reason, note: z.string().trim().max(300).optional() })
    .strict(),
]);
const decisionSchema = z.object({ note: z.string().trim().max(300).optional() }).strict();
const revealSchema = z.object({ reason: z.string().trim().min(5, 'Say why you need to see it').max(200) }).strict();
const credentialSchema = z
  .object({
    /** Omit to generate one with the ISP's password policy. */
    password: z
      .string()
      .min(4)
      .max(64)
      .regex(/^[\x21-\x7e]+$/, 'Letters, numbers and symbols only, no spaces')
      .optional(),
    disconnect: z.boolean().optional(),
  })
  .strict();
const portalSchema = z.object({ mode: z.enum(['link', 'temporary']) }).strict();
const timelineQuery = z
  .object({
    before: z.coerce.date().optional(),
    kinds: z
      .string()
      .max(100)
      .transform((s) => s.split(',').filter((k) => ['payment', 'invoice', 'ticket', 'message', 'change', 'session'].includes(k)))
      .optional(),
  })
  .strict();
const creditLimitSchema = z.object({ limitKes: z.number().int().min(0).max(1_000_000) }).strict();
const approvalsQuery = z.object({ status: z.enum(['requested', 'all']).default('requested') }).strict();

/** Customer control (MASTER_PLAN §23). */
@Controller()
export class CustomerControlController {
  constructor(
    private readonly control: CustomerControlService,
    private readonly credits: CreditService,
  ) {}

  @RequirePermissions('customers.extend')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('customers/:id/extend')
  @HttpCode(200)
  extend(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(extendSchema)) b: z.infer<typeof extendSchema>) {
    const input = 'until' in b ? { until: b.until } : { amount: b.amount, unit: b.unit };
    return this.control.extend(s, id, { input, reason: b.reason, note: b.note });
  }

  /** Extra time (customers.extend) and credit (payments.approve): each person sees what they may decide. */
  @RequireAnyPermission('customers.extend', 'payments.approve')
  @Get('approvals')
  async approvals(@CurrentStaff() s: StaffPrincipal, @Query(zBody(approvalsQuery)) q: z.infer<typeof approvalsQuery>) {
    return { data: await this.control.listApprovals(s, q.status) };
  }

  /** How much credit one person may give or take by hand per day, and how much I did today. */
  @RequirePermissions('payments.approve')
  @Get('approvals/credit-limit')
  creditLimit(@CurrentStaff() s: StaffPrincipal) {
    return this.credits.limits(s);
  }

  /** Owner only, after confirming it is them. */
  @RequirePermissions('payments.approve')
  @RequireStepUp()
  @Put('approvals/credit-limit')
  setCreditLimit(@CurrentStaff() s: StaffPrincipal, @Body(zBody(creditLimitSchema)) b: z.infer<typeof creditLimitSchema>) {
    return this.credits.setLimit(s, b.limitKes);
  }

  @RequireAnyPermission('customers.extend', 'payments.approve')
  @Post('approvals/:id/approve')
  @HttpCode(200)
  approve(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(decisionSchema)) b: z.infer<typeof decisionSchema>) {
    return this.control.decide(s, id, true, b.note);
  }

  @RequireAnyPermission('customers.extend', 'payments.approve')
  @Post('approvals/:id/reject')
  @HttpCode(200)
  reject(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(decisionSchema)) b: z.infer<typeof decisionSchema>) {
    return this.control.decide(s, id, false, b.note);
  }

  @RequireAnyPermission('customers.extend', 'payments.approve')
  @Post('approvals/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.control.cancelApproval(s, id);
  }

  @RequirePermissions('customers.search', 'credentials.reveal')
  @RequireStepUp()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('service-accounts/:id/reveal')
  @HttpCode(200)
  reveal(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(revealSchema)) b: z.infer<typeof revealSchema>) {
    return this.control.revealCredential(s, id, b.reason);
  }

  @RequirePermissions('network.manage')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('service-accounts/:id/password')
  @HttpCode(200)
  setPassword(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(credentialSchema)) b: z.infer<typeof credentialSchema>) {
    return this.control.setCredential(s, id, b);
  }

  @RequirePermissions('customers.edit')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('customers/:id/portal-password')
  @HttpCode(200)
  portalPassword(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(portalSchema)) b: z.infer<typeof portalSchema>) {
    return this.control.portalPassword(s, id, b.mode);
  }

  @RequirePermissions('customers.search', 'network.view')
  @Get('customers/:id/sessions')
  async sessions(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.control.sessions(id) };
  }

  @RequirePermissions('network.manage')
  @Post('customers/:id/sessions/:sessionId/kick')
  @HttpCode(200)
  kick(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Param('sessionId', ParseUUIDPipe) sessionId: string) {
    return this.control.kick(s, id, sessionId);
  }

  @RequirePermissions('customers.search')
  @Get('customers/:id/timeline')
  timeline(@Param('id', ParseUUIDPipe) id: string, @Query(zBody(timelineQuery)) q: z.infer<typeof timelineQuery>) {
    return this.control.timeline(id, { before: q.before, kinds: q.kinds });
  }
}
