import { Module } from '@nestjs/common';
import { PauseController } from './pause.controller';
import { CustomerKycController } from './kyc.controller';
import { CustomersController } from './customers.controller';
import { MeController } from './me.controller';
import { CustomersService } from './customers.service';
import { CustomerControlController } from './control/customer-control.controller';
import { CustomerControlService } from './control/customer-control.service';
import { CreditService } from './control/credit.service';
import { PaymentStepsController } from './payment-steps.controller';
import { PaymentStepsService } from './payment-steps.service';
import { CustomerLocationController } from './customer-location.controller';
import { CustomerLocationService } from './customer-location.service';
import { BulkChangesController } from './bulk/bulk.controller';
import { BulkChangesService } from './bulk/bulk.service';

@Module({
  controllers: [CustomersController, BulkChangesController, MeController, CustomerControlController, CustomerLocationController, CustomerKycController, PauseController, PaymentStepsController],
  providers: [CustomersService, CustomerControlService, CreditService, PaymentStepsService, CustomerLocationService, BulkChangesService],
  exports: [CustomersService, BulkChangesService, CustomerControlService, CustomerLocationService],
})
export class CustomersModule {}
