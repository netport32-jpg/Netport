import { Controller, Get } from '@nestjs/common';
import { CurrentStaff, Principals } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { EntitlementsService } from './entitlements.service';

/** Any staff member may read this: the console uses it to explain why something is not available. */
@Principals('staff')
@Controller('entitlements')
export class EntitlementsController {
  constructor(private readonly entitlements: EntitlementsService) {}

  @Get()
  mine(@CurrentStaff() s: StaffPrincipal) {
    return this.entitlements.summary(s.tenantId);
  }
}
