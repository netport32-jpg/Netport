import { Global, Module } from '@nestjs/common';
import { CustomerUsageController, MyUsageController } from './usage.controller';
import { UsageService } from './usage.service';

/** Sessions, usage charts, statements and receipts from RADIUS accounting (§20). */
@Global()
@Module({
  controllers: [MyUsageController, CustomerUsageController],
  providers: [UsageService],
  exports: [UsageService],
})
export class UsageModule {}
