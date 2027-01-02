import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Audit, CurrentStaff, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { addSchema, bookSchema, cancelSchema, emptySchema, listSchema, noteSchema, patchSchema, promptSchema, settingsSchema } from './connections.dto';
import { ConnectionsService } from './connections.service';

/** "New requests" in the console. Fixed paths come before `:id`. */
@Controller('connection-requests')
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  @RequireAnyPermission('requests.manage', 'customers.view')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal, @Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.connections.list(s, q);
  }

  @RequireAnyPermission('requests.manage', 'customers.view')
  @Get('summary')
  summary(@CurrentStaff() s: StaffPrincipal) {
    return this.connections.summary(s);
  }

  @RequirePermissions('settings.rules')
  @Get('settings')
  settings(@CurrentStaff() s: StaffPrincipal) {
    return this.connections.settings(s);
  }

  @RequirePermissions('settings.rules')
  @Audit('connection_request.settings', 'tenant')
  @Put('settings')
  setSettings(@CurrentStaff() s: StaffPrincipal, @Body(zBody(settingsSchema)) b: z.infer<typeof settingsSchema>) {
    return this.connections.setSettings(s, b);
  }

  /** Someone who called or walked in. */
  @RequirePermissions('requests.manage')
  @Post()
  add(@CurrentStaff() s: StaffPrincipal, @Body(zBody(addSchema)) b: z.infer<typeof addSchema>) {
    return this.connections.add(s, b);
  }

  @RequireAnyPermission('requests.manage', 'customers.view')
  @Get(':id')
  get(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.connections.get(s, id);
  }

  @RequirePermissions('requests.manage')
  @Audit('connection_request.updated', 'connection_request')
  @Patch(':id')
  update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(patchSchema)) b: z.infer<typeof patchSchema>) {
    return this.connections.update(s, id, b);
  }

  @RequirePermissions('requests.manage')
  @Audit('connection_request.contacted', 'connection_request')
  @HttpCode(200)
  @Post(':id/contacted')
  contacted(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(emptySchema)) _b: z.infer<typeof emptySchema>) {
    return this.connections.contacted(s, id);
  }

  @RequirePermissions('requests.manage')
  @Audit('connection_request.no_coverage', 'connection_request')
  @HttpCode(200)
  @Post(':id/no-coverage')
  noCoverage(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(noteSchema)) b: z.infer<typeof noteSchema>) {
    return this.connections.noCoverage(s, id, b.note);
  }

  @RequirePermissions('requests.manage')
  @Audit('connection_request.reopened', 'connection_request')
  @HttpCode(200)
  @Post(':id/reopen')
  reopen(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(emptySchema)) _b: z.infer<typeof emptySchema>) {
    return this.connections.reopen(s, id);
  }

  @RequirePermissions('requests.manage')
  @Audit('connection_request.cancelled', 'connection_request')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(cancelSchema)) b: z.infer<typeof cancelSchema>) {
    return this.connections.cancel(s, id, b.reason);
  }

  @RequirePermissions('requests.manage', 'jobs.manage')
  @HttpCode(200)
  @Post(':id/book')
  book(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(bookSchema)) b: z.infer<typeof bookSchema>) {
    return this.connections.book(s, id, b);
  }

  @RequirePermissions('requests.manage')
  @Audit('connection_request.prompt_sent', 'connection_request')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post(':id/send-prompt')
  sendPrompt(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(promptSchema)) b: z.infer<typeof promptSchema>) {
    return this.connections.sendPrompt(s, id, b.idempotencyKey);
  }
}
