import { Global, Module } from '@nestjs/common';
import { HttpPaystackClient, MockPaystackClient, PaystackClient } from './paystack/paystack.client';
import { PaystackSettlement } from './paystack/paystack-settlement.service';
import { PaystackWebhooksController } from './paystack/paystack-webhooks.controller';
import { PaymentRoutesController } from './payment-routes.controller';
import { PaymentRoutingService } from './payment-routing.service';
import { env } from '../config/env';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaymentLedger } from './payment-ledger.service';
import { PaymentHooks } from './payment-hooks';
import { PaymentsProcessor } from './payments.processor';
import { StatementImportService } from './statement-import.service';
import { StatementUndoService } from './statement-undo.service';
import { StatementDifferencesService } from './statement-differences.service';
import { StatementsController } from './statements.controller';
import { MissedPaymentsService } from './mpesa/missed-payments.service';
import { MissedPaymentsController } from './mpesa/missed-payments.controller';
import { ReversalsService } from './reversals.service';
import { PaymentMatching } from './payment-matching.service';
import { PaymentDecisionsService } from './payment-decisions.service';
import { DarajaClient, HttpDarajaClient, MockDarajaClient } from './mpesa/daraja.client';
import { DarajaCredentialResolver } from './mpesa/credentials';
import { DarajaService } from './mpesa/daraja.service';
import { MpesaCallbacksService } from './mpesa/callbacks.service';
import { MpesaWebhooksController } from './mpesa/webhooks.controller';
import { GatewaysController } from './gateways/gateways.controller';
import { GatewaysService } from './gateways/gateways.service';
import { PayMethodsService } from './pay-methods.service';

@Global()
@Module({
  // Static paths (routes, collections, statements, missed) must register before PaymentsController's GET :id.
  controllers: [PaymentRoutesController, StatementsController, MissedPaymentsController, GatewaysController, PaymentsController, MpesaWebhooksController, PaystackWebhooksController],
  providers: [
    PaymentsService,
    PaymentLedger,
    PaymentHooks,
    PaymentsProcessor,
    StatementImportService,
    StatementUndoService,
    StatementDifferencesService,
    MissedPaymentsService,
    ReversalsService,
    PaymentMatching,
    PaymentDecisionsService,
    DarajaCredentialResolver,
    DarajaService,
    MpesaCallbacksService,
    PaymentRoutingService,
    PaystackSettlement,
    GatewaysService,
    PayMethodsService,
    { provide: PaystackClient, useFactory: () => (env.PAYSTACK_DRIVER === 'mock' ? new MockPaystackClient() : new HttpPaystackClient()) },
    { provide: DarajaClient, useFactory: () => (env.MPESA_DRIVER === 'mock' ? new MockDarajaClient() : new HttpDarajaClient()) },
  ],
  exports: [GatewaysService, PayMethodsService, PaymentRoutingService, PaystackClient, PaymentsService, PaymentLedger, PaymentHooks, PaymentsProcessor, ReversalsService, DarajaService, DarajaClient, MpesaCallbacksService],
})
export class PaymentsModule {}
