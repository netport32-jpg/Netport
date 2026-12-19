import { Body, Controller, Get, Headers, Param, ParseIntPipe, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Audit, CurrentStaff, Public, RequirePermissions } from '../../common/decorators';
import type { StaffPrincipal } from '../../common/principal';
import { listOf } from '../../common/pagination';
import { zBody } from '../../common/zod.pipe';
import { routerBearer } from '../router-bearer';
import { DiscoveryService } from './discovery.service';

const createSchema = z.object({ nasId: z.uuid().nullable().optional() }).strict();
const importSchema = z
  .object({
    nasId: z.uuid().optional(),
    profiles: z.array(z.object({ profile: z.string().min(1).max(64), planId: z.uuid() }).strict()).max(200),
    users: z
      .array(z.object({ username: z.string().min(1).max(64), phone: z.string().trim().min(9).max(16), fullName: z.string().trim().max(120).optional() }).strict())
      .min(1)
      .max(5000),
    serviceUntil: z.iso.date().nullable().optional(),
  })
  .strict();

/** Switching from another billing system (MASTER_PLAN §29): discover → review → import. */
@Controller()
export class DiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  @RequirePermissions('network.manage', 'settings.manage')
  @Audit('router.discovery_create', 'router_discovery')
  @Post('network/discoveries')
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) b: z.infer<typeof createSchema>) {
    return this.discovery.create(s.tenantId, s.id, b);
  }

  @RequirePermissions('network.view')
  @Get('network/discoveries')
  async list() {
    return listOf(await this.discovery.list());
  }

  @RequirePermissions('network.view')
  @Get('network/discoveries/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.discovery.get(id);
  }

  @RequirePermissions('network.manage', 'customers.edit')
  @Audit('router.discovery_import', 'router_discovery')
  @Post('network/discoveries/:id/import')
  import(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(importSchema)) b: z.infer<typeof importSchema>) {
    return this.discovery.import(s.tenantId, id, b);
  }

  // ---------- Called by the router (public, token-authenticated) ----------

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('r/d/:file')
  async script(@Param('file') file: string, @Res() res: Response) {
    const m = /^([A-Za-z0-9_-]{16,64})\.rsc$/.exec(file);
    if (!m) {
      res.status(404).type('text/plain').send('# Not found');
      return;
    }
    try {
      res.setHeader('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send(await this.discovery.renderScript(m[1]));
    } catch (err) {
      // Shown in the router terminal.
      res.status(410).type('text/plain').send(`:error "NetPort: ${(err as Error).message.replace(/[\r\n"]/g, ' ')}"`);
    }
  }

  /** One chunk of the export (raw bytes; see the raw body parser in app.setup). */
  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Post('r/discovery/part/:part/:size')
  part(
    @Headers('authorization') authz: string | undefined,
    @Param('part', ParseIntPipe) part: number,
    @Param('size', ParseIntPipe) size: number,
    @Req() req: Request,
  ) {
    return this.discovery.receivePart(routerBearer(authz), part, size, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('r/discovery/finish/:parts/:size')
  finish(@Headers('authorization') authz: string | undefined, @Param('parts', ParseIntPipe) parts: number, @Param('size', ParseIntPipe) size: number) {
    return this.discovery.finish(routerBearer(authz), parts, size);
  }
}
