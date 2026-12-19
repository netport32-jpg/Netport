import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { zBody, zPatch } from '../common/zod.pipe';
import { CampaignsService } from './campaigns.service';

const zHref = z
  .string()
  .trim()
  .max(300)
  .refine((v) => (v.startsWith('/') && !v.startsWith('//')) || /^https:\/\/[^\s]+$/i.test(v), 'Use an in-app path (e.g. /app/subscription) or an https:// link');

const campaignFields = {
  title: z.string().trim().min(3).max(80),
  description: z.string().trim().min(3).max(300),
  ctaLabel: z.string().trim().min(1).max(30),
  ctaHref: zHref.optional(),
  bannerUrl: z.url({ protocol: /^https$/ }).max(500).nullable().optional(),
  accentColor: z
    .string()
    .trim()
    .regex(/^(\d{1,3} \d{1,3}% \d{1,3}%|#[0-9a-fA-F]{6})$/, 'Use an HSL triplet like "162 75% 43%" or a hex colour')
    .optional(),
  audience: z.enum(['all', 'plan', 'segment', 'users']).optional(),
  audiencePlanIds: z.array(z.uuid()).max(50).optional(),
  audienceSegment: z.enum(['active', 'expiring', 'suspended', 'new']).nullable().optional(),
  audienceUserIds: z.array(z.uuid()).max(5000).optional(),
  channels: z.array(z.enum(['in_app', 'push', 'sms', 'dashboard_card'])).min(1).max(4).optional(),
  linkedVoucherId: z.uuid().nullable().optional(),
  offerRules: z
    .object({
      audience: z.enum(['active', 'expiring_in_days', 'expired', 'inactive_days']),
      audienceDays: z.number().int().min(1).max(365).optional(),
      offerType: z.enum(['extra_days', 'amount_off_fixed', 'percent_off']),
      offerValue: z.number().min(0).max(1_000_000),
      stackWithVoucher: z.boolean().optional(),
      requirePayBeforeDue: z.boolean().optional(),
    })
    .strict()
    .nullable()
    .optional(),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
};
const createSchema = z.object(campaignFields).strict();
const patchSchema = zPatch(z.object(campaignFields));
const pauseSchema = z.object({ paused: z.boolean() }).strict();
const listSchema = zPageQuery.extend({ status: z.enum(['scheduled', 'active', 'paused', 'ended']).optional() }).strict();
const trackSchema = z.object({ event: z.enum(['impression', 'click', 'dismiss']) }).strict();

@Controller()
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @RequirePermissions('campaigns.view')
  @Get('campaigns/kpis')
  kpis() {
    return this.campaigns.kpis();
  }

  @RequirePermissions('campaigns.view')
  @Get('campaigns')
  list(@Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.campaigns.list(q);
  }

  @RequirePermissions('campaigns.manage')
  @Audit('campaign.create', 'campaign')
  @Post('campaigns')
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) body: z.infer<typeof createSchema>) {
    return this.campaigns.create(s, body);
  }

  @RequirePermissions('campaigns.view')
  @Get('campaigns/:id/analytics')
  analytics(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.analytics(id);
  }

  @RequirePermissions('campaigns.manage')
  @Audit('campaign.update', 'campaign')
  @Patch('campaigns/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(patchSchema)) body: z.infer<typeof patchSchema>) {
    return this.campaigns.update(id, body);
  }

  @RequirePermissions('campaigns.manage')
  @Audit('campaign.pause', 'campaign')
  @Post('campaigns/:id/pause')
  pause(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(pauseSchema)) body: z.infer<typeof pauseSchema>) {
    return this.campaigns.update(id, { isPaused: body.paused });
  }

  @RequirePermissions('campaigns.manage')
  @Audit('campaign.delete', 'campaign')
  @Delete('campaigns/:id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.remove(id);
  }

  @Principals('subscriber')
  @Get('me/campaigns')
  mine(@CurrentSubscriber() s: SubscriberPrincipal) {
    return this.campaigns.forCustomer(s);
  }

  @Principals('subscriber')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('me/campaigns/:id/track')
  track(@CurrentSubscriber() s: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(trackSchema)) body: z.infer<typeof trackSchema>) {
    return this.campaigns.track(s, id, body.event);
  }
}
