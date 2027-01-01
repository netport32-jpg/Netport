import { Controller, Get } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Principals } from '../common/decorators';
import { BusinessDashboardService } from './business-dashboard.service';

/** NetPort's own business figures. Like the rest of the platform console, the whole team may look. */
@Principals('platform_owner')
@Controller('platform')
export class BusinessDashboardController {
  constructor(private readonly business: BusinessDashboardService) {}

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('business')
  overview() {
    return this.business.overview();
  }
}
