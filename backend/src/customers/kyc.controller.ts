import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, CurrentStaff, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { badRequest, notFound } from '../common/errors';
import { decryptSecret, encryptSecret } from '../common/crypto';
import { zBody } from '../common/zod.pipe';
import { DatabaseService } from '../database/database.service';
import { customers, type CustomerIdType } from '../database/schema';

const idSchema = z
  .object({
    idType: z.enum(['national_id', 'passport', 'alien_id', 'company_reg', 'other']).nullable(),
    idNumber: z.string().trim().min(4).max(40).regex(/^[A-Za-z0-9 /-]+$/, 'Letters, numbers, spaces, / and - only').nullable().optional(),
  })
  .strict();

/**
 * Customer identity (KYC): the document type and number, which some ISPs must keep for the
 * regulator. The number is encrypted with the ISP's key; screens show only its last 4 characters,
 * and seeing the whole number is a separate, logged action.
 */
@Principals('staff')
@Controller('customers/:id/kyc')
export class CustomerKycController {
  constructor(private readonly db: DatabaseService) {}

  @RequirePermissions('customers.edit')
  @Audit('customer.kyc_set', 'customer')
  @Put()
  async set(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(idSchema)) b: { idType: CustomerIdType | null; idNumber?: string | null }) {
    if (b.idType && !b.idNumber) throw badRequest('ID_NUMBER_REQUIRED', 'Enter the document number');
    const number = b.idType && b.idNumber ? b.idNumber.replace(/\s+/g, '').toUpperCase() : null;
    const [row] = await this.db.withTenant(s.tenantId, (tx) =>
      tx
        .update(customers)
        .set({
          idType: b.idType,
          idNumberEnc: number ? encryptSecret(number, s.tenantId) : null,
          idNumberLast4: number ? number.slice(-4) : null,
          // A changed document needs checking again.
          kycVerifiedAt: null,
          kycVerifiedById: null,
          updatedAt: new Date(),
        })
        .where(and(eq(customers.id, id), eq(customers.tenantId, s.tenantId), isNull(customers.deletedAt)))
        .returning({ idType: customers.idType, last4: customers.idNumberLast4 }),
    );
    if (!row) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    return { idType: row.idType, idNumberLast4: row.last4, verifiedAt: null };
  }

  /** Someone saw the original document and it matches. */
  @RequirePermissions('customers.edit')
  @Audit('customer.kyc_verify', 'customer')
  @HttpCode(200)
  @Post('verify')
  async verify(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    const now = new Date();
    const [row] = await this.db.withTenant(s.tenantId, (tx) =>
      tx
        .update(customers)
        .set({ kycVerifiedAt: now, kycVerifiedById: s.support ? null : s.id, updatedAt: now })
        .where(and(eq(customers.id, id), eq(customers.tenantId, s.tenantId)))
        .returning({ idType: customers.idType, last4: customers.idNumberLast4 }),
    );
    if (!row) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    if (!row.idType) throw badRequest('NO_ID', 'Add the ID document first');
    return { idType: row.idType, idNumberLast4: row.last4, verifiedAt: now.toISOString() };
  }

  /** The whole number, for when it must be read out or checked. Logged every time. */
  @RequirePermissions('customers.edit')
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Audit('customer.kyc_reveal', 'customer')
  @Get('number')
  async reveal(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    const [row] = await this.db.withTenant(s.tenantId, (tx) =>
      tx.select({ enc: customers.idNumberEnc }).from(customers).where(and(eq(customers.id, id), eq(customers.tenantId, s.tenantId))),
    );
    if (!row) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    return { idNumber: row.enc ? decryptSecret(row.enc, s.tenantId) : null };
  }
}
