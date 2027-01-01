import { Module } from '@nestjs/common';
import { TenancyModule } from '../tenancy/tenancy.module';
import { ConnectionCheckController } from './connection-check.controller';
import { ConnectionCheckService } from './connection-check.service';

@Module({
  imports: [TenancyModule],
  controllers: [ConnectionCheckController],
  providers: [ConnectionCheckService],
  exports: [ConnectionCheckService],
})
export class ConnectionCheckModule {}
