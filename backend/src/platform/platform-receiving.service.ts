import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { decryptSecret, encryptSecret, GLOBAL_ENCRYPTION_AAD, last4, randomToken } from '../common/crypto';
import { badRequest } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import {
  platformReceivingSettings,
  type PlatformCollectionMode,
  type PlatformCredentialMode,
  type PlatformMpesaInstrument,
} from '../database/schema';
import type { DarajaCredentials } from '../payments/mpesa/daraja.client';

type Row = typeof platformReceivingSettings.$inferSelect;

export interface PlatformReceivingPublicDto {
  mpesaEnabled: boolean;
  mpesaInstrument: PlatformMpesaInstrument;
  mpesaShortcode: string | null;
  mpesaTillNumber: string | null;
  mpesaAccountLabel: string | null;
  collectionMode: PlatformCollectionMode;
  stkAvailable: boolean;
  /** NetPort's Paystack checkout is set up: ISPs can pay by card, M-Pesa or bank in one step. */
  checkoutAvailable: boolean;
  bankEnabled: boolean;
  bankName: string | null;
  bankAccountName: string | null;
  bankAccountNumber: string | null;
  bankBranch: string | null;
  instructionsNote: string | null;
  defaultSmsKesPerSegment: number;
  suspendAfterDays: number;
  suspensionGraceDays: number;
  /** Account reference hint for Paybill (usually tenant slug). */
  payHint?: string;
}

export interface PlatformReceivingOwnerDto extends PlatformReceivingPublicDto {
  /** Month-end invoices wait for approval before ISPs see them. */
  invoiceReview: boolean;
  credentialMode: PlatformCredentialMode;
  environment: 'sandbox' | 'production';
  credentials: {
    consumerKey: { configured: boolean; last4: string | null };
    consumerSecret: { configured: boolean };
    passkey: { configured: boolean; last4: string | null };
    usingEnvPlatformApp: boolean;
  };
  webhookCallbackUrl: string;
  paystack: { enabled: boolean; configured: boolean; last4: string | null; webhookUrl: string };
}

export interface UpdateReceivingInput {
  mpesaEnabled?: boolean;
  mpesaInstrument?: PlatformMpesaInstrument;
  mpesaShortcode?: string | null;
  mpesaTillNumber?: string | null;
  mpesaAccountLabel?: string | null;
  collectionMode?: PlatformCollectionMode;
  credentialMode?: PlatformCredentialMode;
  environment?: 'sandbox' | 'production';
  consumerKey?: string | null;
  consumerSecret?: string | null;
  passkey?: string | null;
  clearConsumerKey?: boolean;
  clearConsumerSecret?: boolean;
  clearPasskey?: boolean;
  bankEnabled?: boolean;
  bankName?: string | null;
  bankAccountName?: string | null;
  bankAccountNumber?: string | null;
  bankBranch?: string | null;
  instructionsNote?: string | null;
  defaultSmsKesPerSegment?: number;
  suspendAfterDays?: number;
  suspensionGraceDays?: 7 | 14 | 30;
  invoiceReview?: boolean;
  rotateWebhookToken?: boolean;
  paystackEnabled?: boolean;
  paystackSecretKey?: string | null;
  clearPaystackSecret?: boolean;
}

/** Where Paystack sends NetPort's own payment events. */
export function platformPaystackWebhookUrl() {
  return `${env.API_PUBLIC_URL.replace(/\/$/, '')}/webhooks/paystack-platform`;
}

function callbackUrl(token: string) {
  return `${env.API_PUBLIC_URL.replace(/\/$/, '')}/webhooks/lnm/platform/stk/${token}`;
}

function stkReady(row: Row): boolean {
  if (!row.mpesaEnabled || row.collectionMode !== 'stk_live') return false;
  if (!row.mpesaShortcode || !row.passkeyEnc) return false;
  if (row.credentialMode === 'own_app') return !!(row.consumerKeyEnc && row.consumerSecretEnc);
  return !!(env.MPESA_PLATFORM_CONSUMER_KEY && env.MPESA_PLATFORM_CONSUMER_SECRET);
}

@Injectable()
export class PlatformReceivingService {
  constructor(private readonly db: DatabaseService) {}

  async ensureRow(): Promise<Row> {
    return this.db.asSystem(async (tx) => {
      const [existing] = await tx.select().from(platformReceivingSettings).limit(1);
      if (existing) return existing;
      const [created] = await tx
        .insert(platformReceivingSettings)
        .values({ webhookToken: randomToken(24) })
        .onConflictDoNothing()
        .returning();
      if (created) return created;
      // Someone else created it between our read and our insert.
      const [theirs] = await tx.select().from(platformReceivingSettings).limit(1);
      return theirs;
    });
  }

  toPublic(row: Row, payHint?: string): PlatformReceivingPublicDto {
    return {
      mpesaEnabled: row.mpesaEnabled,
      mpesaInstrument: row.mpesaInstrument,
      mpesaShortcode: row.mpesaShortcode,
      mpesaTillNumber: row.mpesaTillNumber,
      mpesaAccountLabel: row.mpesaAccountLabel,
      collectionMode: row.collectionMode,
      stkAvailable: stkReady(row),
      checkoutAvailable: row.paystackEnabled && !!row.paystackSecretEnc,
      bankEnabled: row.bankEnabled,
      bankName: row.bankName,
      bankAccountName: row.bankAccountName,
      bankAccountNumber: row.bankAccountNumber,
      bankBranch: row.bankBranch,
      instructionsNote: row.instructionsNote,
      defaultSmsKesPerSegment: row.defaultSmsKesPerSegment,
      suspendAfterDays: row.suspendAfterDays,
      suspensionGraceDays: row.suspensionGraceDays,
      payHint,
    };
  }

  toOwner(row: Row): PlatformReceivingOwnerDto {
    return {
      ...this.toPublic(row),
      invoiceReview: row.invoiceReview,
      credentialMode: row.credentialMode,
      environment: row.environment,
      credentials: {
        consumerKey: { configured: !!row.consumerKeyEnc, last4: row.consumerKeyLast4 },
        consumerSecret: { configured: !!row.consumerSecretEnc },
        passkey: { configured: !!row.passkeyEnc, last4: row.passkeyLast4 },
        usingEnvPlatformApp: row.credentialMode === 'platform_app' && !!(env.MPESA_PLATFORM_CONSUMER_KEY && env.MPESA_PLATFORM_CONSUMER_SECRET),
      },
      webhookCallbackUrl: callbackUrl(row.webhookToken),
      paystack: {
        enabled: row.paystackEnabled,
        configured: !!row.paystackSecretEnc,
        last4: row.paystackSecretLast4,
        webhookUrl: platformPaystackWebhookUrl(),
      },
    };
  }

  async getOwner() {
    return this.toOwner(await this.ensureRow());
  }

  async getPublic(payHint?: string) {
    return this.toPublic(await this.ensureRow(), payHint);
  }

  async update(input: UpdateReceivingInput) {
    const row = await this.ensureRow();
    const patch: Partial<Row> = {};

    if (input.mpesaEnabled !== undefined) patch.mpesaEnabled = input.mpesaEnabled;
    if (input.mpesaInstrument !== undefined) patch.mpesaInstrument = input.mpesaInstrument;
    if (input.mpesaShortcode !== undefined) patch.mpesaShortcode = input.mpesaShortcode?.trim() || null;
    if (input.mpesaTillNumber !== undefined) patch.mpesaTillNumber = input.mpesaTillNumber?.trim() || null;
    if (input.mpesaAccountLabel !== undefined) patch.mpesaAccountLabel = input.mpesaAccountLabel?.trim() || null;
    if (input.collectionMode !== undefined) patch.collectionMode = input.collectionMode;
    if (input.credentialMode !== undefined) patch.credentialMode = input.credentialMode;
    if (input.environment !== undefined) patch.environment = input.environment;
    if (input.invoiceReview !== undefined) patch.invoiceReview = input.invoiceReview;
    if (input.bankEnabled !== undefined) patch.bankEnabled = input.bankEnabled;
    if (input.bankName !== undefined) patch.bankName = input.bankName?.trim() || null;
    if (input.bankAccountName !== undefined) patch.bankAccountName = input.bankAccountName?.trim() || null;
    if (input.bankAccountNumber !== undefined) patch.bankAccountNumber = input.bankAccountNumber?.trim() || null;
    if (input.bankBranch !== undefined) patch.bankBranch = input.bankBranch?.trim() || null;
    if (input.instructionsNote !== undefined) patch.instructionsNote = input.instructionsNote?.trim() || null;
    if (input.defaultSmsKesPerSegment !== undefined) {
      if (input.defaultSmsKesPerSegment < 0 || input.defaultSmsKesPerSegment > 100) {
        throw badRequest('INVALID_SMS_PRICE', 'SMS price must be 0–100 KES per segment');
      }
      patch.defaultSmsKesPerSegment = input.defaultSmsKesPerSegment;
    }
    if (input.suspendAfterDays !== undefined) {
      if (input.suspendAfterDays < 0 || input.suspendAfterDays > 90) {
        throw badRequest('INVALID_SUSPEND_AFTER', 'suspendAfterDays must be 0–90');
      }
      patch.suspendAfterDays = input.suspendAfterDays;
    }
    if (input.suspensionGraceDays !== undefined) {
      if (![7, 14, 30].includes(input.suspensionGraceDays)) {
        throw badRequest('INVALID_GRACE_DAYS', 'Grace period must be 7, 14, or 30 days');
      }
      patch.suspensionGraceDays = input.suspensionGraceDays;
    }

    if (input.clearConsumerKey) {
      patch.consumerKeyEnc = null;
      patch.consumerKeyLast4 = null;
    } else if (input.consumerKey) {
      patch.consumerKeyEnc = encryptSecret(input.consumerKey, GLOBAL_ENCRYPTION_AAD);
      patch.consumerKeyLast4 = last4(input.consumerKey);
    }
    if (input.clearConsumerSecret) {
      patch.consumerSecretEnc = null;
    } else if (input.consumerSecret) {
      patch.consumerSecretEnc = encryptSecret(input.consumerSecret, GLOBAL_ENCRYPTION_AAD);
    }
    if (input.clearPasskey) {
      patch.passkeyEnc = null;
      patch.passkeyLast4 = null;
    } else if (input.passkey) {
      patch.passkeyEnc = encryptSecret(input.passkey, GLOBAL_ENCRYPTION_AAD);
      patch.passkeyLast4 = last4(input.passkey);
    }
    if (input.rotateWebhookToken) patch.webhookToken = randomToken(24);
    if (input.clearPaystackSecret) {
      patch.paystackSecretEnc = null;
      patch.paystackSecretLast4 = null;
      patch.paystackEnabled = false;
    } else if (input.paystackSecretKey) {
      if (!/^sk_(live|test)_[A-Za-z0-9]{20,}$/.test(input.paystackSecretKey)) {
        throw badRequest('PAYSTACK_KEY_INVALID', 'Paste the secret key from Paystack → Settings → API keys (it starts with sk_live_ or sk_test_)');
      }
      patch.paystackSecretEnc = encryptSecret(input.paystackSecretKey, GLOBAL_ENCRYPTION_AAD);
      patch.paystackSecretLast4 = last4(input.paystackSecretKey);
    }
    if (input.paystackEnabled !== undefined) patch.paystackEnabled = input.paystackEnabled;

    const merged = { ...row, ...patch };
    if (merged.collectionMode === 'stk_live') {
      if (!merged.mpesaShortcode) throw badRequest('SHORTCODE_REQUIRED', 'M-Pesa shortcode is required for STK');
      if (!merged.passkeyEnc) throw badRequest('PASSKEY_REQUIRED', 'Lipa na M-Pesa passkey is required for STK');
      if (merged.credentialMode === 'own_app' && (!merged.consumerKeyEnc || !merged.consumerSecretEnc)) {
        throw badRequest('DARAJA_CREDS_REQUIRED', 'Own Daraja app requires consumer key and secret');
      }
      if (
        merged.credentialMode === 'platform_app' &&
        !(env.MPESA_PLATFORM_CONSUMER_KEY && env.MPESA_PLATFORM_CONSUMER_SECRET)
      ) {
        throw badRequest(
          'PLATFORM_DARAJA_MISSING',
          'Set MPESA_PLATFORM_CONSUMER_KEY/SECRET or switch credential mode to own_app',
        );
      }
    }

    if (merged.paystackEnabled && !merged.paystackSecretEnc) {
      throw badRequest('PAYSTACK_KEY_REQUIRED', 'Save your Paystack secret key before turning card payments on');
    }

    const [updated] = await this.db.asSystem((tx) =>
      tx.update(platformReceivingSettings).set(patch).where(eq(platformReceivingSettings.id, row.id)).returning(),
    );
    return this.toOwner(updated);
  }

  /** Resolve Daraja credentials for platform STK (ISP → NetPort Till). */
  async resolveCredentials(row?: Row): Promise<{ creds: DarajaCredentials; row: Row; businessShortCode: string; partyB: string; transactionType: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline'; callbackUrl: string }> {
    const r = row ?? (await this.ensureRow());
    if (!stkReady(r)) throw badRequest('STK_NOT_CONFIGURED', 'Platform STK is not configured. Use payment instructions + claim.');

    let consumerKey: string;
    let consumerSecret: string;
    if (r.credentialMode === 'own_app') {
      consumerKey = decryptSecret(r.consumerKeyEnc!, GLOBAL_ENCRYPTION_AAD);
      consumerSecret = decryptSecret(r.consumerSecretEnc!, GLOBAL_ENCRYPTION_AAD);
    } else {
      consumerKey = env.MPESA_PLATFORM_CONSUMER_KEY!;
      consumerSecret = env.MPESA_PLATFORM_CONSUMER_SECRET!;
    }
    const passkey = decryptSecret(r.passkeyEnc!, GLOBAL_ENCRYPTION_AAD);
    const businessShortCode = r.mpesaShortcode!;
    const partyB =
      r.mpesaInstrument === 'till' ? (r.mpesaTillNumber || r.mpesaShortcode!) : r.mpesaShortcode!;
    const transactionType = r.mpesaInstrument === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline';

    return {
      creds: { consumerKey, consumerSecret, passkey, environment: r.environment },
      row: r,
      businessShortCode,
      partyB,
      transactionType,
      callbackUrl: callbackUrl(r.webhookToken),
    };
  }

  /** NetPort's Paystack secret key, or null when checkout is off. */
  async paystackSecret(): Promise<string | null> {
    const row = await this.ensureRow();
    if (!row.paystackEnabled || !row.paystackSecretEnc) return null;
    return decryptSecret(row.paystackSecretEnc, GLOBAL_ENCRYPTION_AAD);
  }

  /** The key even when checkout is switched off, so late webhooks for earlier payments still verify. */
  async paystackSecretForWebhook(): Promise<string | null> {
    const row = await this.ensureRow();
    return row.paystackSecretEnc ? decryptSecret(row.paystackSecretEnc, GLOBAL_ENCRYPTION_AAD) : null;
  }

  async findByWebhookToken(token: string): Promise<Row | undefined> {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return undefined;
    const [row] = await this.db.asSystem((tx) =>
      tx.select().from(platformReceivingSettings).where(eq(platformReceivingSettings.webhookToken, token)).limit(1),
    );
    return row;
  }
}
