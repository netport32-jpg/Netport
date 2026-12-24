import { Controller, Get, Header } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Public } from '../common/decorators';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { platformPlans } from '../database/schema';

/** NetPort's own prices for the website, so a change in the owner's Prices page shows there by itself. */
@Controller('public')
export class PublicPricingController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get('pricing')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=600')
  async pricing() {
    const [p] = await this.db.asSystem((tx) => tx.select().from(platformPlans).where(eq(platformPlans.id, 'starter')).limit(1));
    return { pppoeRateKes: p?.priceKes ?? null, hotspotPercentBps: p?.percentBps ?? null, minimumKes: p?.minimumKes ?? null, trialDays: env.TRIAL_DAYS };
  }
}
