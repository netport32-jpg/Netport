import { Module } from '@nestjs/common';
import { CustomersController } from './customers.controller';
import { MeController } from './me.controller';
import { CustomersService } from './customers.service';
import { CustomerControlController } from './control/customer-control.controller';
import { CustomerControlService } from './control/customer-control.service';

@Module({
  controllers: [CustomersController, MeController, CustomerControlController],
  providers: [CustomersService, CustomerControlService],
  exports: [CustomersService, CustomerControlService],
})
export class CustomersModule {}
