import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { Audit, CurrentPrincipal, CurrentStaff, CurrentSubscriber, Principals, Public, RequirePermissions } from '../common/decorators';
import type { Principal, StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { forbidden } from '../common/errors';
import { zBody, zEmail, zPhone } from '../common/zod.pipe';
import { TenantResolver } from '../tenancy/tenant-resolver.service';
import { ReferralsService } from './referrals.service';

const zCode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{3,40}$/, 'Invalid referral code');

const programSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    isActive: z.boolean(),
    rewardType: z.enum(['discount', 'free_days', 'credit', 'voucher']),
    rewardValue: z.number().int().min(0).max(100_000),
    linkedVoucherId: z.uuid().nullable().optional(),
    minQualifyingPlanIds: z.array(z.uuid()).max(50).default([]),
    maxReferralsPerMonth: z.number().int().min(1).max(1000),
    qualifyingPaymentCount: z.number().int().min(1).max(12),
    referrerMinDays: z.number().int().min(0).max(365).default(0),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict();

const listSchema = zPageQuery
  .extend({
    status: z.enum(['pending', 'signed_up', 'qualified', 'rewarded', 'rejected', 'expired']).optional(),
    referrerCustomerId: z.uuid().optional(),
    search: z.string().trim().min(1).max(60).optional(),
  })
  .strict();

const pageSchema = zPageQuery.strict();

const attributeSchema = z
  .object({
    code: zCode,
    name: z.string().trim().min(2).max(80).optional(),
    email: zEmail.optional(),
    phone: zPhone.optional(),
  })
  .strict()
  .refine((b) => b.email || b.phone, 'Provide a phone number or email');

@Controller()
export class ReferralsController {
  constructor(
    private readonly referrals: ReferralsService,
    private readonly tenants: TenantResolver,
  ) {}

  /** Staff need referrals.view; subscribers may read the program terms. */
  @Principals('staff', 'subscriber')
  @Get('referrals/program')
  program(@CurrentPrincipal() p: Principal) {
    if (p.type === 'platform_owner' || (p.type === 'staff' && !p.permissions.has('referrals.view'))) throw forbidden();
    return this.referrals.getProgram(p.tenantId);
  }

  @RequirePermissions('referrals.manage')
  @Audit('referral_program.update', 'referral_program')
  @Put('referrals/program')
  putProgram(@CurrentStaff() s: StaffPrincipal, @Body(zBody(programSchema)) body: z.infer<typeof programSchema>) {
    return this.referrals.putProgram(s, body);
  }

  @RequirePermissions('referrals.view')
  @Get('referrals/kpis')
  kpis() {
    return this.referrals.kpis();
  }

  @RequirePermissions('referrals.view')
  @Get('referrals')
  list(@CurrentStaff() s: StaffPrincipal, @Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.referrals.list(s.tenantId, q);
  }

  @Principals('subscriber')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('me/referrals/code')
  myCode(@CurrentSubscriber() s: SubscriberPrincipal) {
    return this.referrals.myCode(s);
  }

  @Principals('subscriber')
  @Get('me/referrals/rewards')
  myRewards(@CurrentSubscriber() s: SubscriberPrincipal, @Query(zBody(pageSchema)) q: z.infer<typeof pageSchema>) {
    return this.referrals.listMyRewards(s, q);
  }

  @Principals('subscriber')
  @Get('me/referrals')
  mine(@CurrentSubscriber() s: SubscriberPrincipal, @Query(zBody(pageSchema)) q: z.infer<typeof pageSchema>) {
    return this.referrals.listMine(s, q);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('public/referrals/:code')
  async lookup(@Req() req: Request, @Param('code', zBody(zCode)) code: string) {
    const tenant = await this.tenants.require(req);
    return this.referrals.publicLookup(tenant.id, code);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('public/referrals/attribute')
  async attribute(@Req() req: Request, @Body(zBody(attributeSchema)) body: z.infer<typeof attributeSchema>) {
    const tenant = await this.tenants.require(req);
    return this.referrals.attribute(tenant.id, body);
  }
}
