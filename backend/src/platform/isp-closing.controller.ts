import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentOwner, CurrentStaff, Principals, RequireStepUp } from '../common/decorators';
import { forbidden } from '../common/errors';
import { listOf } from '../common/pagination';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { IspClosingService } from './isp-closing.service';

const requestSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();
const noteSchema = z.object({ note: z.string().trim().max(500).optional() }).strict();

const ownerOnly = (s: StaffPrincipal) => {
  if (!s.isOwner || s.support) throw forbidden('Only the workspace owner can close the account', 'OWNER_ONLY');
};

/** The ISP's owner closes the account. Under /saas-billing, so it also works while a bill is unpaid. */
@Principals('staff')
@Controller('saas-billing/closing')
export class IspClosingController {
  constructor(private readonly closing: IspClosingService) {}

  @Get()
  view(@CurrentStaff() s: StaffPrincipal) {
    ownerOnly(s);
    return this.closing.view(s.tenantId);
  }

  @RequireStepUp()
  @Post()
  request(@CurrentStaff() s: StaffPrincipal, @Body(zBody(requestSchema)) b: z.infer<typeof requestSchema>) {
    ownerOnly(s);
    return this.closing.request(s.tenantId, s, b.reason);
  }

  /** No extra check: keeping the account open is always safe. */
  @Post('cancel')
  cancel(@CurrentStaff() s: StaffPrincipal) {
    ownerOnly(s);
    return this.closing.cancel(s.tenantId, s);
  }
}

@Principals('platform_owner')
@Controller('platform/closing-requests')
export class PlatformClosingController {
  constructor(private readonly closing: IspClosingService) {}

  @Get()
  async list() {
    return listOf(await this.closing.list());
  }

  @Post(':id/reopen')
  reopen(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(noteSchema)) b: z.infer<typeof noteSchema>) {
    return this.closing.reopen(id, o, b.note);
  }
}
