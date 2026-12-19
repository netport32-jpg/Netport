import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zBody, zPatch } from '../common/zod.pipe';
import { DatabaseService } from '../database/database.service';
import { IncidentsService } from './incidents.service';

const listSchema = zPageQuery.extend({ status: z.enum(['open', 'resolved', 'all']).default('open') }).strict();
const zMessage = z.string().trim().min(10, 'Write at least a short sentence').max(320, 'Keep it to two SMS (320 characters)');
const zEta = z.iso.datetime({ offset: true });

const declareSchema = z
  .object({
    title: z.string().trim().min(4).max(140),
    siteId: z.uuid().nullable().optional(),
    nasIds: z.array(z.uuid()).max(50).optional(),
    publicMessage: zMessage.nullable().optional(),
    eta: zEta.nullable().optional(),
    customerImpact: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.siteId || b.nasIds?.length || b.customerImpact === false, { message: 'Pick the site or routers affected', path: ['siteId'] });

const patchSchema = z
  .object({
    status: z.enum(['suspected', 'confirmed', 'mitigating', 'resolved']).optional(),
    title: z.string().trim().min(4).max(140).optional(),
    publicMessage: zMessage.nullable().optional(),
    eta: zEta.nullable().optional(),
    rootCause: z.string().trim().max(1000).nullable().optional(),
    forceMajeure: z.boolean().optional(),
  })
  .strict();

const notifySchema = z
  .object({ inApp: z.boolean().default(true), sms: z.boolean().default(false) })
  .strict()
  .refine((b) => b.inApp || b.sms, 'Pick at least one channel');

const prefsSchema = zPatch(
  z.object({
    autoDetect: z.boolean(),
    pageOnCall: z.boolean(),
    notifyInApp: z.boolean(),
    notifySms: z.boolean(),
    attachTickets: z.boolean(),
    pauseSuspensions: z.boolean(),
    defaultOnCallStaffId: z.uuid().nullable(),
  }),
).strict();

const onCallSchema = z.object({ staffId: z.uuid().nullable() }).strict();

/** Who can see outages: the network team, and front-line agents who field the calls about them. */
const SEE_INCIDENTS = ['network.view', 'network.incidents', 'tickets.view'] as const;

/** Network → Incidents (§8.2). Viewing: see SEE_INCIDENTS; acting on incidents needs network.incidents. */
@Controller('incidents')
export class IncidentsController {
  constructor(
    private readonly incidents: IncidentsService,
    private readonly db: DatabaseService,
  ) {}

  @RequireAnyPermission(...SEE_INCIDENTS)
  @Get()
  list(@Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.incidents.list(q);
  }

  @RequirePermissions('network.view')
  @Get('settings')
  getPrefs(@CurrentStaff() s: StaffPrincipal) {
    return this.db.tx((tx) => this.incidents.prefs(tx, s.tenantId));
  }

  @RequirePermissions('settings.manage')
  @Audit('incidents.settings', 'tenant')
  @Put('settings')
  setPrefs(@CurrentStaff() s: StaffPrincipal, @Body(zBody(prefsSchema)) b: z.infer<typeof prefsSchema>) {
    return this.incidents.setPrefs(s.tenantId, b);
  }

  @RequirePermissions('network.view')
  @Get('on-call')
  onCall() {
    return this.incidents.onCallList();
  }

  @RequirePermissions('network.incidents')
  @Audit('incidents.on_call', 'site')
  @Put('on-call/sites/:siteId')
  setOnCall(@Param('siteId', ParseUUIDPipe) siteId: string, @Body(zBody(onCallSchema)) b: z.infer<typeof onCallSchema>) {
    return this.incidents.setOnCall(siteId, b.staffId);
  }

  @RequirePermissions('network.incidents')
  @Audit('incident.declare', 'incident')
  @Post()
  declare(@CurrentStaff() s: StaffPrincipal, @Body(zBody(declareSchema)) b: z.infer<typeof declareSchema>) {
    return this.incidents.declare(s, b);
  }

  @RequireAnyPermission(...SEE_INCIDENTS)
  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.incidents.detail(id);
  }

  @RequireAnyPermission(...SEE_INCIDENTS)
  @Get(':id/affected')
  affected(@Param('id', ParseUUIDPipe) id: string, @Query(zBody(zPageQuery.strict())) q: { page: number; limit: number }) {
    return this.incidents.affected(id, q);
  }

  @RequirePermissions('network.incidents')
  @Audit('incident.update', 'incident')
  @Patch(':id')
  update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(patchSchema)) b: z.infer<typeof patchSchema>) {
    return this.incidents.update(s, id, b);
  }

  @RequirePermissions('network.incidents')
  @Get(':id/notify-estimate')
  notifyEstimate(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.incidents.notifyEstimate(s.tenantId, id);
  }

  @RequirePermissions('network.incidents')
  @Audit('incident.notify', 'incident')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':id/notify')
  notify(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(notifySchema)) b: z.infer<typeof notifySchema>) {
    return this.incidents.notifyAffected(s.tenantId, id, b, { type: 'staff', id: s.id });
  }

  @RequirePermissions('network.incidents')
  @Audit('incident.page', 'incident')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':id/page')
  page(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.incidents.page(s.tenantId, id, { type: 'staff', id: s.id });
  }
}

/** Outage banner in the subscriber app. */
@Principals('subscriber')
@Controller('me/incidents')
export class MyIncidentsController {
  constructor(private readonly incidents: IncidentsService) {}

  @Get()
  mine(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.incidents.forCustomer(sub.tenantId, sub.id);
  }
}
