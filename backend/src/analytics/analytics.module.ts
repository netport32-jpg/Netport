import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { AnalyticsController } from './analytics.controller';
import { TodayController } from './today.controller';
import { TodayService } from './today.service';
import { ReportsService } from './reports.service';

@Module({
  imports: [BillingModule],
  controllers: [AnalyticsController, TodayController],
  providers: [TodayService, ReportsService],
  exports: [ReportsService],
})
export class AnalyticsModule {}
