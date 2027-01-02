import { Module } from '@nestjs/common';
import { PlatformTaxController } from './platform-tax.controller';
import { PracticeKra } from './practice-kra';
import { TaxAccess } from './tax-access.service';
import { MeTaxController, TaxController, TaxWebhookController } from './tax.controller';
import { TaxDays } from './tax-days.service';
import { TaxPlanner } from './tax-planner.service';
import { TaxPractice } from './tax-practice.service';
import { DigiTaxProvider, TaxProvider } from './tax-provider';
import { TaxSellers } from './tax-sellers.service';
import { TaxSender } from './tax-sender.service';
import { TaxStages } from './tax-stage.service';

@Module({
  controllers: [TaxController, MeTaxController, TaxWebhookController, PlatformTaxController],
  providers: [TaxAccess, TaxPlanner, TaxSender, TaxDays, TaxPractice, PracticeKra, TaxSellers, TaxStages, { provide: TaxProvider, useFactory: () => new DigiTaxProvider() }],
  exports: [TaxSender, TaxDays, TaxPractice],
})
export class TaxModule {}
