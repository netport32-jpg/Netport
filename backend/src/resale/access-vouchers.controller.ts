import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { forbidden } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { AccessVouchersService, batchInputSchema } from './access-vouchers.service';
import { ResellersService } from './resellers.service';

const idem = z.string().trim().min(8).max(80);
const createBody = z.object({ batch: batchInputSchema, idempotencyKey: idem }).strict();
const listQuery = z
  .object({ resellerId: z.uuid().optional(), status: z.enum(['active', 'void']).optional(), before: z.iso.datetime().optional(), limit: z.coerce.number().int().min(1).max(200).optional() })
  .strict();
const codesQuery = z.object({ markPrinted: z.enum(['true', 'false']).optional(), unusedOnly: z.enum(['true', 'false']).optional() }).strict();
const voidBody = z.object({ refund: z.boolean().optional() }).strict();
const extendBody = z.object({ useBy: z.iso.date().optional(), windowEnd: z.coerce.date().optional() }).strict();
const lookupBody = z.object({ code: z.string().trim().min(4).max(40) }).strict();
export const sellBody = z.object({ planId: z.uuid(), phone: z.string().trim().min(9).max(16), idempotencyKey: idem }).strict();

/** Voucher studio (MASTER_PLAN §30.2), staff side. Codes are only shown to access_codes.manage. */
@Controller('access-vouchers')
export class AccessVouchersController {
  constructor(
    private readonly db: DatabaseService,
    private readonly vouchers: AccessVouchersService,
    private readonly resellers: ResellersService,
  ) {}

  @RequirePermissions('access_codes.view')
  @Get('stats')
  stats() {
    return this.vouchers.stats();
  }

  @RequirePermissions('access_codes.view')
  @Get('batches')
  list(@Query(zBody(listQuery)) q: z.infer<typeof listQuery>) {
    return this.vouchers.listBatches(q);
  }

  @RequirePermissions('access_codes.view')
  @Get('batches/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.vouchers.batch(id);
  }

  /** Generate a batch; with `resellerId` it is handed to that reseller (charged if wholesale). Idempotent per key. */
  @RequirePermissions('access_codes.manage')
  @Audit('access_voucher.batch_create', 'access_voucher_batch')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('batches')
  async create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createBody)) b: z.infer<typeof createBody>) {
    const batch = b.batch;
    if (batch.resellerId) {
      if (!s.permissions.has('resellers.manage')) throw forbidden('Missing permission: resellers.manage', 'MISSING_PERMISSION');
      const r = await this.resellers.assignBatch(s, batch.resellerId, batch, b.idempotencyKey);
      return this.vouchers.batch(r.batchId);
    }
    const key = `create:${s.id}:${b.idempotencyKey}`;
    const id = await this.db.tx(async (tx) => {
      const prior = await this.vouchers.batchByKey(tx, key);
      if (prior) return prior.id;
      return (await this.vouchers.createBatch(tx, s.tenantId, batch, { type: 'staff', id: s.id }, { clientKey: key })).id;
    });
    return this.vouchers.batch(id);
  }

  /** The codes, for print / PDF / CSV. Audited: whoever holds these holds the stock. */
  @RequirePermissions('access_codes.manage')
  @Audit('access_voucher.codes_export', 'access_voucher_batch')
  @Get('batches/:id/codes')
  codes(@Param('id', ParseUUIDPipe) id: string, @Query(zBody(codesQuery)) q: z.infer<typeof codesQuery>) {
    return this.vouchers.codes(id, { markPrinted: q.markPrinted === 'true', statuses: q.unusedOnly === 'true' ? ['unused'] : undefined });
  }

  @RequirePermissions('access_codes.manage')
  @Audit('access_voucher.batch_void', 'access_voucher_batch')
  @Post('batches/:id/void')
  @HttpCode(200)
  voidBatch(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(voidBody)) b: z.infer<typeof voidBody>) {
    return this.vouchers.voidBatch(id, b, { type: 'staff', id: s.id });
  }

  @RequirePermissions('access_codes.manage')
  @Audit('access_voucher.batch_extend', 'access_voucher_batch')
  @Post('batches/:id/extend')
  @HttpCode(200)
  extend(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(extendBody)) b: z.infer<typeof extendBody>) {
    return this.vouchers.extendBatch(id, b);
  }

  @RequirePermissions('access_codes.manage')
  @Audit('access_voucher.void', 'access_voucher')
  @Post('vouchers/:id/void')
  @HttpCode(200)
  voidCode(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(voidBody)) b: z.infer<typeof voidBody>) {
    return this.vouchers.voidCode(id, b, { type: 'staff', id: s.id });
  }

  /** Support: check a code a customer reads out (in the body, so it never lands in access logs). */
  @RequirePermissions('access_codes.view')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('lookup')
  @HttpCode(200)
  lookup(@CurrentStaff() s: StaffPrincipal, @Body(zBody(lookupBody)) b: z.infer<typeof lookupBody>) {
    return this.vouchers.lookup(s.tenantId, b.code);
  }

  /** "Sell one now": a code by SMS to the buyer's phone. */
  @RequirePermissions('access_codes.manage')
  @Audit('access_voucher.sell', 'access_voucher')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('sell')
  @HttpCode(200)
  sell(@CurrentStaff() s: StaffPrincipal, @Body(zBody(sellBody)) b: z.infer<typeof sellBody>) {
    return this.vouchers.sell(s.tenantId, { planId: b.planId, phone: b.phone, saleKey: b.idempotencyKey }, { type: 'staff', id: s.id }, null);
  }
}
