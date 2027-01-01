import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { SubscriberPrincipal } from '../common/principal';
import { PaymentStepsService } from './payment-steps.service';

/** One payment, step by step: received, matched, credited, internet on. */
@Controller()
export class PaymentStepsController {
  constructor(private readonly steps: PaymentStepsService) {}

  @RequirePermissions('payments.view')
  @Get('payments/:id/steps')
  forStaff(@Param('id', ParseUUIDPipe) id: string) {
    return this.steps.view(id);
  }

  @Principals('subscriber')
  @Get('me/payments/:id/steps')
  forCustomer(@CurrentSubscriber() sub: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.steps.view(id, sub.id);
  }
}
