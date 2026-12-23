import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { unprocessable } from '../common/errors';
import { assertStepUp } from '../common/step-up';
import { listOf, zPageQuery } from '../common/pagination';
import { zBody, zPatch } from '../common/zod.pipe';
import { TenantSettingsService } from '../tenancy/tenant-settings.service';
import { NetworkService, toRouterDto, WIFI_CHANGES_PER_HOUR } from './network.service';

const host = z
  .string()
  .trim()
  .min(3)
  .max(253)
  .regex(/^[A-Za-z0-9.:-]+$/, 'Use a hostname or IP address');

const nasSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    host,
    port: z.coerce.number().int().min(1).max(65535).default(443),
    useTls: z.boolean().default(true),
    apiUsername: z.string().trim().min(1).max(64),
    apiPassword: z.string().min(1).max(128),
  })
  .strict();

const serviceAccountSchema = z
  .object({
    customerId: z.uuid(),
    nasId: z.uuid(),
    type: z.enum(['pppoe', 'hotspot']),
    /** Omit to generate from the username policy. */
    username: z.string().trim().regex(/^[A-Za-z0-9._@-]{1,64}$/, 'Letters, numbers and . _ @ - only').optional(),
    password: z.string().min(4).max(64).regex(/^[\x21-\x7E]+$/, 'Use letters, numbers and symbols (no spaces)').optional(),
    profile: z.string().trim().max(64).nullable().optional(),
  })
  .strict();

const routerSchema = z
  .object({
    vendor: z.enum(['mikrotik', 'tplink', 'huawei', 'zte', 'generic']),
    model: z.string().trim().max(60).default(''),
    serial: z.string().trim().max(60).default(''),
    adapter: z.enum(['mikrotik_rest', 'tr069_genieacs', 'none']).default('none'),
    managementIp: host.nullable().optional(),
    managementPort: z.coerce.number().int().min(1).max(65535).nullable().optional(),
    managementUseTls: z.boolean().default(true),
    apiUsername: z.string().trim().max(64).nullable().optional(),
    apiPassword: z.string().max(128).nullable().optional(),
    acsDeviceId: z.string().trim().max(128).nullable().optional(),
    wifiInterface: z.string().trim().max(64).nullable().optional(),
    ssid: z.string().trim().max(32).default(''),
  })
  .strict();

/** WPA2-PSK passphrase: 8-63 printable ASCII characters. */
const wifiPasswordSchema = z
  .object({
    newPassword: z
      .string()
      .min(8, 'Use at least 8 characters')
      .max(63, 'Use at most 63 characters')
      .regex(/^[\x20-\x7E]+$/, 'Use letters, numbers and standard symbols only'),
    idempotencyKey: z.string().trim().min(8).max(80),
  })
  .strict();

const commandListSchema = zPageQuery
  .extend({ customerId: z.uuid().optional(), status: z.enum(['queued', 'running', 'applied', 'failed', 'skipped']).optional() })
  .strict();

@Controller()
export class NetworkController {
  constructor(
    private readonly network: NetworkService,
    private readonly settings: TenantSettingsService,
  ) {}

  // ---------- NAS (core routers) ----------

  @RequirePermissions('network.view')
  @Get('network/nas')
  async listNas() {
    return listOf(await this.network.listNas());
  }

  @RequirePermissions('network.manage', 'settings.manage')
  @Audit('nas.create', 'nas_device')
  @Post('network/nas')
  createNas(@CurrentStaff() s: StaffPrincipal, @Body(zBody(nasSchema)) b: z.infer<typeof nasSchema>) {
    return this.network.createNas(s.tenantId, b);
  }

  @RequirePermissions('network.manage', 'settings.manage')
  @Audit('nas.update', 'nas_device')
  @Patch('network/nas/:id')
  updateNas(
    @CurrentStaff() s: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(zPatch(nasSchema))) b: Partial<z.infer<typeof nasSchema>>,
  ) {
    // Changing the router's API login is a credential rotation (§7.3); renaming isn't.
    if (b.apiPassword !== undefined || b.apiUsername !== undefined) assertStepUp(s);
    return this.network.updateNas(id, b);
  }

  @RequirePermissions('network.manage', 'settings.manage')
  @Audit('nas.delete', 'nas_device')
  @Delete('network/nas/:id')
  deleteNas(@Param('id', ParseUUIDPipe) id: string, @Query(zBody(z.object({ moveTo: z.uuid().optional() }).strict())) q: { moveTo?: string }) {
    return this.network.deleteNas(id, { moveTo: q.moveTo });
  }

  @RequirePermissions('network.manage')
  @Get('network/nas/:id/removal-check')
  removalCheck(@Param('id', ParseUUIDPipe) id: string) {
    return this.network.removalCheck(id);
  }

  @RequirePermissions('network.manage')
  @Post('network/nas/:id/test')
  testNas(@Param('id', ParseUUIDPipe) id: string) {
    return this.network.testNas(id);
  }

  // ---------- Service accounts (PPPoE / hotspot) ----------

  @RequirePermissions('network.view')
  @Get('customers/:customerId/service-accounts')
  async listServiceAccounts(@Param('customerId', ParseUUIDPipe) customerId: string) {
    return listOf(await this.network.listServiceAccounts(customerId));
  }

  @RequirePermissions('network.manage')
  @Audit('service_account.create', 'service_account')
  @Post('network/service-accounts')
  createServiceAccount(@CurrentStaff() s: StaffPrincipal, @Body(zBody(serviceAccountSchema)) b: z.infer<typeof serviceAccountSchema>) {
    return this.network.createServiceAccount(s.tenantId, b);
  }

  @RequirePermissions('network.manage')
  @Audit('service_account.delete', 'service_account')
  @Delete('network/service-accounts/:id')
  deleteServiceAccount(@Param('id', ParseUUIDPipe) id: string) {
    return this.network.deleteServiceAccount(id);
  }

  @RequirePermissions('network.manage')
  @Audit('service_account.suspend', 'service_account')
  @Post('network/service-accounts/:id/suspend')
  suspendServiceAccount(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.network.setServiceAccountAccess(s.tenantId, id, 'suspend', s.id);
  }

  @RequirePermissions('network.manage')
  @Audit('service_account.restore', 'service_account')
  @Post('network/service-accounts/:id/restore')
  restoreServiceAccount(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.network.setServiceAccountAccess(s.tenantId, id, 'restore', s.id);
  }

  // ---------- Customer routers (CPE) ----------

  @RequirePermissions('network.view')
  @Get('network/routers')
  listRouters(
    @Query(zBody(zPageQuery.extend({ status: z.enum(['online', 'offline', 'unknown']).optional(), search: z.string().trim().max(80).optional() }).strict()))
    q: { page: number; limit: number; status?: 'online' | 'offline' | 'unknown'; search?: string },
  ) {
    return this.network.listRouters(q);
  }

  @RequirePermissions('network.view')
  @Get('customers/:customerId/router')
  async customerRouter(@Param('customerId', ParseUUIDPipe) customerId: string) {
    const r = await this.network.routerFor(customerId);
    return { router: r ? toRouterDto(r) : null };
  }

  @RequirePermissions('network.manage')
  @Audit('router.upsert', 'customer', 'customerId')
  @Put('customers/:customerId/router')
  upsertRouter(@CurrentStaff() s: StaffPrincipal, @Param('customerId', ParseUUIDPipe) customerId: string, @Body(zBody(routerSchema)) b: z.infer<typeof routerSchema>) {
    return this.network.upsertRouter(s.tenantId, customerId, b);
  }

  @RequirePermissions('network.manage')
  @Audit('router.delete', 'customer', 'customerId')
  @Delete('customers/:customerId/router')
  deleteRouter(@Param('customerId', ParseUUIDPipe) customerId: string) {
    return this.network.deleteRouter(customerId);
  }

  @RequirePermissions('network.manage')
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Audit('router.wifi_password_change', 'customer', 'customerId')
  @Post('customers/:customerId/router/wifi-password')
  staffWifi(@CurrentStaff() s: StaffPrincipal, @Param('customerId', ParseUUIDPipe) customerId: string, @Body(zBody(wifiPasswordSchema)) b: z.infer<typeof wifiPasswordSchema>) {
    return this.network.changeWifiPassword(s.tenantId, customerId, b.newPassword, { type: 'staff', id: s.id }, b.idempotencyKey);
  }

  @RequirePermissions('network.manage')
  @Audit('router.reboot', 'customer', 'customerId')
  @Post('customers/:customerId/router/reboot')
  reboot(@CurrentStaff() s: StaffPrincipal, @Param('customerId', ParseUUIDPipe) customerId: string) {
    return this.network.reboot(s.tenantId, customerId, { type: 'staff', id: s.id });
  }

  @RequirePermissions('network.view')
  @Get('network/commands')
  listCommands(@Query(zBody(commandListSchema)) q: z.infer<typeof commandListSchema>) {
    return this.network.listCommands(q);
  }

  @RequirePermissions('network.view')
  @Get('network/commands/:id')
  getCommand(@Param('id', ParseUUIDPipe) id: string) {
    return this.network.getCommand(id);
  }

  // ---------- Subscriber self-service ----------

  @Principals('subscriber')
  @Get('me/router')
  async myRouter(@CurrentSubscriber() sub: SubscriberPrincipal) {
    const r = await this.network.routerFor(sub.id);
    const history = r ? await this.network.listCommands({ page: 1, limit: 10, customerId: sub.id }) : null;
    return {
      router: r ? toRouterDto(r) : null,
      limits: { wifiChangesPerHour: WIFI_CHANGES_PER_HOUR },
      recentCommands: history?.data.filter((c) => c.targetType === 'router_cpe') ?? [],
    };
  }

  @Principals('subscriber')
  @Throttle({ default: { limit: WIFI_CHANGES_PER_HOUR * 2, ttl: 3_600_000 } })
  @Audit('router.wifi_password_change', 'router')
  @Post('me/router/wifi-password')
  async myWifi(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(wifiPasswordSchema)) b: z.infer<typeof wifiPasswordSchema>) {
    const features = await this.settings.features(sub.tenantId);
    if (features.routerSelfService === false) {
      throw unprocessable('ROUTER_SELF_SERVICE_DISABLED', 'Wi-Fi self-service is turned off for this ISP. Contact support.');
    }
    return this.network.changeWifiPassword(sub.tenantId, sub.id, b.newPassword, { type: 'subscriber', id: sub.id }, b.idempotencyKey);
  }

  /** Restart my router from the app: only when the ISP turns it on, and at most 3 times an hour. */
  @Principals('subscriber')
  @Throttle({ default: { limit: 3, ttl: 3_600_000 } })
  @Audit('router.reboot', 'router')
  @Post('me/router/reboot')
  async myReboot(@CurrentSubscriber() sub: SubscriberPrincipal) {
    const features = await this.settings.features(sub.tenantId);
    if (!features.routerSelfService || !features.selfServiceReboot) {
      throw unprocessable('REBOOT_DISABLED', 'Restarting the router from the app is not available. Contact support.');
    }
    return this.network.reboot(sub.tenantId, sub.id, { type: 'subscriber', id: sub.id });
  }

  @Principals('subscriber')
  @Get('me/router/commands/:id')
  myCommand(@CurrentSubscriber() sub: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.network.getCommand(id, sub.id);
  }
}
