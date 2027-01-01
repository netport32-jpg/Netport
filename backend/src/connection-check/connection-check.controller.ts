import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { ConnectionCheckService } from './connection-check.service';

/** "Why am I offline?" for the customer, and the same answer for staff on the customer's page. */
@Controller()
export class ConnectionCheckController {
  constructor(private readonly checks: ConnectionCheckService) {}

  @Principals('subscriber')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('me/connection-check')
  mine(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.checks.check(sub.tenantId, sub.id);
  }

  @RequirePermissions('customers.search')
  @Get('customers/:id/connection-check')
  forCustomer(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.checks.check(s.tenantId, id);
  }
}
