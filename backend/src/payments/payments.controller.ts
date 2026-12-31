import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, CurrentPrincipal, CurrentStaff, Principals, RequirePermissions, RequireStepUp } from '../common/decorators';
import type { Principal, StaffPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { zBody, zKes, zPhone } from '../common/zod.pipe';
import { forbidden, notFound } from '../common/errors';
import { env, isProd } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { payments, tenantCollectionAccounts } from '../database/schema';
import { PaymentsService } from './payments.service';
import { StatementImportService } from './statement-import.service';
import { ReversalsService } from './reversals.service';
import { PaymentDecisionsService } from './payment-decisions.service';
import { MpesaCallbacksService } from './mpesa/callbacks.service';
import { toPaymentDto } from './payment.dto';

const initiateSchema = z
  .object({
    idempotencyKey: z.string().trim().min(8).max(80),
    planId: z.uuid().optional(),
    invoiceId: z.uuid().optional(),
    amount: zKes.refine((v) => v >= 1, 'Minimum KES 1').optional(),
    phone: zPhone.optional(),
    voucherCode: z.string().trim().min(2).max(40).optional(),
    customerId: z.uuid().optional(),
    nasId: z.uuid().optional(),
  })
  .strict();

const listSchema = zPageQuery
  .extend({
    status: z.enum(['pending', 'processing', 'pending_approval', 'success', 'failed', 'cancelled', 'expired', 'reversed', 'duplicate']).optional(),
    method: z.enum(['stk', 'c2b', 'claim', 'statement', 'manual', 'voucher', 'credit', 'checkout']).optional(),
    customerId: z.uuid().optional(),
    search: z.string().trim().max(60).optional(),
    from: z.iso.datetime({ offset: true }).or(z.iso.date()).optional(),
    to: z.iso.datetime({ offset: true }).or(z.iso.date()).optional(),
  })
  .strict();

const manualSchema = z
  .object({
    customerId: z.uuid(),
    amount: zKes.refine((v) => v >= 1, 'Minimum KES 1'),
    provider: z.enum(['mpesa', 'bank', 'manual']),
    reference: z.string().trim().min(4).max(40).optional(),
    note: z.string().trim().max(200).optional(),
    paidAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

const approveSchema = z
  .object({
    amount: zKes.refine((v) => v >= 1).optional(),
    customerId: z.uuid().optional(),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

const heldSchema = z.object({ decision: z.enum(['separate', 'same']), note: z.string().trim().max(300).optional() }).strict();
const moveSchema = z
  .object({ customerId: z.uuid(), reason: z.string().trim().min(3).max(300), fromCustomerId: z.uuid().optional() })
  .strict();
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
const importSchema = z
  .object({ csv: z.string().min(10).max(5_000_000), provider: z.enum(['mpesa', 'bank']).default('mpesa') })
  .strict();
const reversalSchema = z.object({ amount: zKes.refine((v) => v >= 1).optional(), reason: z.string().trim().min(3).max(300) }).strict();
const decisionSchema = z.object({ note: z.string().trim().max(300).optional() }).strict();
const completeSchema = z.object({ reference: z.string().trim().min(4).max(40) }).strict();
const reversalListSchema = zPageQuery.extend({ status: z.enum(['requested', 'approved', 'rejected', 'completed']).optional() }).strict();

@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly statements: StatementImportService,
    private readonly reversals: ReversalsService,
    private readonly decisions: PaymentDecisionsService,
    private readonly callbacks: MpesaCallbacksService,
    private readonly db: DatabaseService,
  ) {}

  /**
   * Starts an M-Pesa STK Push. Idempotent per (caller, idempotencyKey): retries return the
   * same payment. Poll GET /payments/:id until status leaves pending/processing.
   */
  @Principals('subscriber', 'staff')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('initiate')
  initiate(@CurrentPrincipal() p: Principal, @Body(zBody(initiateSchema)) body: z.infer<typeof initiateSchema>) {
    if (p.type !== 'staff' && p.type !== 'subscriber') throw forbidden();
    return this.payments.initiate(p, body);
  }

  @RequirePermissions('payments.view')
  @Get()
  list(@Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.payments.list(q);
  }

  /** Unmatched C2B/Till (and similar) pending customer allocation. */
  @RequirePermissions('payments.view')
  @Get('suspense')
  suspense(@Query(zBody(zPageQuery.extend({ search: z.string().trim().max(60).optional() }).strict())) q: { page: number; limit: number; search?: string }) {
    return this.payments.listSuspense(q);
  }

  /** Received but not credited, because an equal payment has no code yet. */
  @RequirePermissions('payments.view')
  @Get('held')
  held(@Query(zBody(zPageQuery.strict())) q: { page: number; limit: number }) {
    return this.decisions.listHeld(q);
  }

  @RequirePermissions('payments.view', 'payments.export')
  @RequireStepUp()
  @Audit('payments.export', 'payment')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="payments.csv"')
  @Get('export.csv')
  export(@Query(zBody(listSchema.omit({ page: true, limit: true }))) q: Omit<z.infer<typeof listSchema>, 'page' | 'limit'>) {
    return this.payments.exportCsv(q);
  }

  @RequirePermissions('payments.approve')
  @Audit('payment.manual_record', 'payment')
  @Post('manual')
  manual(@CurrentStaff() s: StaffPrincipal, @Body(zBody(manualSchema)) body: z.infer<typeof manualSchema>) {
    return this.payments.recordManual(s, body);
  }

  @RequirePermissions('payments.approve')
  @Audit('payment.statement_import', 'payment')
  @Post('statements/import')
  importStatement(@CurrentStaff() s: StaffPrincipal, @Body(zBody(importSchema)) body: z.infer<typeof importSchema>) {
    return this.statements.import(s, body.csv, body.provider);
  }

  // ---- reversals (maker-checker) ----

  @RequirePermissions('payments.refund')
  @Get('reversals')
  listReversals(@Query(zBody(reversalListSchema)) q: z.infer<typeof reversalListSchema>) {
    return this.reversals.list(q);
  }

  @RequirePermissions('payments.refund', 'payments.approve')
  @Audit('reversal.approve', 'reversal_request')
  @Post('reversals/:id/approve')
  approveReversal(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(decisionSchema)) b: z.infer<typeof decisionSchema>) {
    return this.reversals.approve(s, id, b.note);
  }

  @RequirePermissions('payments.refund', 'payments.approve')
  @Audit('reversal.reject', 'reversal_request')
  @Post('reversals/:id/reject')
  rejectReversal(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(reasonSchema)) b: z.infer<typeof reasonSchema>) {
    return this.reversals.reject(s, id, b.reason);
  }

  @RequirePermissions('payments.refund')
  @Audit('reversal.complete', 'reversal_request')
  @Post('reversals/:id/complete')
  completeReversal(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(completeSchema)) b: z.infer<typeof completeSchema>) {
    return this.reversals.complete(s, id, b.reference);
  }

  // ---- single payment ----

  @Principals('subscriber', 'staff')
  @Get(':id')
  get(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.get(p, id);
  }

  @RequirePermissions('payments.approve')
  @Audit('payment.approve', 'payment')
  @Post(':id/approve')
  approve(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(approveSchema)) b: z.infer<typeof approveSchema>) {
    return this.payments.approve(s, id, b);
  }

  @RequirePermissions('payments.approve')
  @Audit('payment.reject', 'payment')
  @Post(':id/reject')
  reject(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(reasonSchema)) b: z.infer<typeof reasonSchema>) {
    return this.payments.reject(s, id, b.reason);
  }

  @RequirePermissions('payments.approve')
  @Audit('payment.held_decide', 'payment')
  @Post(':id/held')
  decideHeld(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(heldSchema)) b: z.infer<typeof heldSchema>) {
    return this.decisions.decideHeld(s, id, b);
  }

  @RequirePermissions('payments.approve')
  @Audit('payment.move', 'payment')
  @Post(':id/move')
  move(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(moveSchema)) b: z.infer<typeof moveSchema>) {
    return this.decisions.move(s, id, b);
  }

  @RequirePermissions('payments.refund')
  @Audit('reversal.request', 'payment')
  @Post(':id/reversals')
  requestReversal(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(reversalSchema)) b: z.infer<typeof reversalSchema>) {
    return this.reversals.request(s, id, b);
  }

  /**
   * Local development only (MPESA_DRIVER=mock): simulate Safaricom's STK callback for a
   * processing payment so the full flow can be exercised without the sandbox.
   */
  @Principals('subscriber', 'staff')
  @Post(':id/dev-simulate')
  async devSimulate(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ outcome: z.enum(['success', 'cancelled']).default('success'), amount: zKes.optional() }).strict()))
    b: { outcome: 'success' | 'cancelled'; amount?: number },
  ) {
    if (isProd || env.MPESA_DRIVER !== 'mock') throw notFound('Route', 'NOT_FOUND');
    const payment = await this.db.tx(async (tx) => {
      const [row] = await tx.select().from(payments).where(eq(payments.id, id));
      return row;
    });
    if (!payment || (p.type === 'subscriber' && payment.customerId !== p.id) || !payment.checkoutRequestId || !payment.collectionAccountId) {
      throw notFound('Payment', 'PAYMENT_NOT_FOUND');
    }
    const token = await this.db.tx(async (tx) => {
      const [a] = await tx.select({ t: tenantCollectionAccounts.webhookToken }).from(tenantCollectionAccounts).where(eq(tenantCollectionAccounts.id, payment.collectionAccountId!));
      return a.t;
    });
    const receipt = `DEV${Date.now().toString(36).toUpperCase()}`.slice(0, 10);
    await this.callbacks.handleStk(token, {
      Body: {
        stkCallback: {
          MerchantRequestID: payment.merchantRequestId ?? 'dev',
          CheckoutRequestID: payment.checkoutRequestId,
          ResultCode: b.outcome === 'success' ? 0 : 1032,
          ResultDesc: b.outcome === 'success' ? 'The service request is processed successfully.' : 'Request cancelled by user',
          CallbackMetadata:
            b.outcome === 'success'
              ? { Item: [{ Name: 'Amount', Value: b.amount ?? payment.amount }, { Name: 'MpesaReceiptNumber', Value: receipt }, { Name: 'PhoneNumber', Value: payment.phone ?? '' }] }
              : undefined,
        },
      },
    });
    const [after] = await this.db.tx((tx) => tx.select().from(payments).where(eq(payments.id, id)));
    return toPaymentDto(after);
  }
}
