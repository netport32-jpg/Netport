import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions, RequireStepUp } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { API_SCOPE_IDS, API_SCOPES, WEBHOOK_EVENT_IDS, WEBHOOK_EVENTS } from './api-keys';
import { DeveloperService } from './developer.service';

const keySchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    scopes: z.array(z.enum(API_SCOPE_IDS)).min(1),
    expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine((b) => !b.expiresAt || Date.parse(b.expiresAt) > Date.now(), { message: 'Pick a date in the future', path: ['expiresAt'] });
const zUrl = z.string().trim().max(500).url();
const endpointSchema = z.object({ url: zUrl, description: z.string().trim().max(120).nullable().optional(), events: z.array(z.enum(WEBHOOK_EVENT_IDS)).min(1) }).strict();
const endpointPatch = z
  .object({ url: zUrl.optional(), description: z.string().trim().max(120).nullable().optional(), events: z.array(z.enum(WEBHOOK_EVENT_IDS)).min(1).optional(), active: z.boolean().optional() })
  .strict();

/** Settings → Developers. Creating keys and endpoints needs a recent second factor. */
@RequirePermissions('developers.manage')
@Controller('developers')
export class DeveloperController {
  constructor(private readonly dev: DeveloperService) {}

  @Get('catalog')
  catalog() {
    return {
      scopes: Object.entries(API_SCOPES).map(([id, label]) => ({ id, label })),
      events: Object.entries(WEBHOOK_EVENTS).map(([id, label]) => ({ id, label })),
    };
  }

  @Get('keys')
  keys() {
    return this.dev.listKeys();
  }

  @RequireStepUp()
  @Audit('developers.key_create', 'api_key')
  @Post('keys')
  createKey(@CurrentStaff() s: StaffPrincipal, @Body(zBody(keySchema)) b: z.infer<typeof keySchema>) {
    return this.dev.createKey(s, b);
  }

  @Audit('developers.key_revoke', 'api_key')
  @Delete('keys/:id')
  revokeKey(@Param('id', ParseUUIDPipe) id: string) {
    return this.dev.revokeKey(id);
  }

  @Get('webhooks')
  endpoints() {
    return this.dev.listEndpoints();
  }

  @RequireStepUp()
  @Audit('developers.webhook_create', 'webhook_endpoint')
  @Post('webhooks')
  createEndpoint(@CurrentStaff() s: StaffPrincipal, @Body(zBody(endpointSchema)) b: z.infer<typeof endpointSchema>) {
    return this.dev.createEndpoint(s, b);
  }

  @Audit('developers.webhook_update', 'webhook_endpoint')
  @Patch('webhooks/:id')
  updateEndpoint(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(endpointPatch)) b: z.infer<typeof endpointPatch>) {
    return this.dev.updateEndpoint(id, b);
  }

  @RequireStepUp()
  @Audit('developers.webhook_rotate_secret', 'webhook_endpoint')
  @Post('webhooks/:id/rotate-secret')
  rotate(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.dev.rotateSecret(id, s.tenantId);
  }

  @Audit('developers.webhook_delete', 'webhook_endpoint')
  @Delete('webhooks/:id')
  deleteEndpoint(@Param('id', ParseUUIDPipe) id: string) {
    return this.dev.deleteEndpoint(id);
  }

  @Get('webhooks/:id/deliveries')
  deliveries(@Param('id', ParseUUIDPipe) id: string) {
    return this.dev.deliveries(id);
  }

  @Audit('developers.webhook_redeliver', 'webhook_delivery')
  @Post('deliveries/:id/redeliver')
  redeliver(@Param('id', ParseUUIDPipe) id: string) {
    return this.dev.redeliver(id);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('webhooks/:id/test')
  test(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.dev.test(id, s.tenantId);
  }
}
