import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { TodayService } from './today.service';

const windowSchema = z.object({ window: z.enum(['today', 'tomorrow']) }).strict();
const searchSchema = z.object({ q: z.string().trim().min(2).max(80) }).strict();

/** Staff home screens (MASTER_PLAN §7): Today, the CS queue search, and the renewals nudge. */
@Controller()
export class TodayController {
  constructor(private readonly today: TodayService) {}

  /**
   * The Overview page, and the cards the Find-a-customer, Finance and Network pages reuse. Each
   * card inside is gated by its own permission, so this only decides who may ask at all.
   */
  @RequireAnyPermission('overview.view', 'customers.search', 'payments.view', 'network.view')
  @Get('dashboard/today')
  get(@CurrentStaff() s: StaffPrincipal) {
    return this.today.today(s);
  }

  @RequirePermissions('customers.view', 'broadcasts.send')
  @Get('dashboard/renewals/remind-estimate')
  estimate(@CurrentStaff() s: StaffPrincipal, @Query(zBody(windowSchema)) q: z.infer<typeof windowSchema>) {
    return this.today.remindEstimate(s, q.window);
  }

  @RequirePermissions('customers.view', 'broadcasts.send')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Audit('renewals.remind_all', 'subscription')
  @Post('dashboard/renewals/remind')
  @HttpCode(200)
  remind(@CurrentStaff() s: StaffPrincipal, @Body(zBody(windowSchema)) b: z.infer<typeof windowSchema>) {
    return this.today.remindAll(s, b.window);
  }

  @RequirePermissions('customers.search')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('search')
  async search(@CurrentStaff() s: StaffPrincipal, @Query(zBody(searchSchema)) q: z.infer<typeof searchSchema>) {
    // Find-a-customer only (no full list): a lookup, not a way to page through everyone, so short
    // fragments return nothing and only the best few matches come back.
    if (!s.permissions.has('customers.view')) {
      if (q.q.trim().length < 3) return { query: q.q.trim(), data: [] };
      const r = await this.today.search(q.q);
      return { ...r, data: r.data.slice(0, 5) };
    }
    return this.today.search(q.q);
  }

  @RequirePermissions('customers.view')
  @Get('dashboard/paid-not-online')
  paidNotOnline() {
    return this.today.paidNotOnline();
  }
}
