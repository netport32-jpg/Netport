import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { env } from '../config/env';
import type { Tx } from '../database/database.service';
import { otpCodes, tenantSettings } from '../database/schema';
import { hashToken, randomDigits, safeEqualHex } from '../common/crypto';
import { badRequest, tooMany } from '../common/errors';
import { MessagingService } from '../messaging/messaging.service';

export interface OtpTarget {
  tenantId: string;
  customerId: string;
  channel: 'sms' | 'email';
  destination: string;
}

/**
 * One-time codes for subscribers (login, captive-portal device claims). Codes are stored hashed
 * with their row id, rate limited per customer, single use, and attempt-capped.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(private readonly messaging: MessagingService) {}

  /** Issues a code and sends it; `message(code, minutes)` is the text. Delivery failures are logged, never surfaced. */
  async issue(tx: Tx, target: OtpTarget, message: (code: string, minutes: number) => { text: string; subject: string }): Promise<void> {
    const recent = await tx
      .select({ createdAt: otpCodes.createdAt })
      .from(otpCodes)
      .where(and(eq(otpCodes.customerId, target.customerId), gt(otpCodes.createdAt, sql`now() - interval '1 hour'`)))
      .orderBy(desc(otpCodes.createdAt));
    if (recent[0]) {
      const elapsed = (Date.now() - recent[0].createdAt.getTime()) / 1000;
      if (elapsed < env.OTP_RESEND_COOLDOWN_SECONDS) {
        throw tooMany('Please wait before requesting another code', Math.ceil(env.OTP_RESEND_COOLDOWN_SECONDS - elapsed));
      }
    }
    if (recent.length >= env.OTP_MAX_SENDS_PER_HOUR) throw tooMany('Too many codes requested. Try again later.', 3600);

    const code = randomDigits(6);
    const id = randomUUID();
    await tx
      .update(otpCodes)
      .set({ consumedAt: new Date() })
      .where(and(eq(otpCodes.customerId, target.customerId), isNull(otpCodes.consumedAt)));
    await tx.insert(otpCodes).values({
      id,
      tenantId: target.tenantId,
      customerId: target.customerId,
      channel: target.channel,
      destination: target.destination,
      codeHash: hashToken(`${id}:${code}`),
      expiresAt: new Date(Date.now() + env.OTP_TTL_SECONDS * 1000),
      maxAttempts: env.OTP_MAX_ATTEMPTS,
    });

    const { text, subject } = message(code, Math.round(env.OTP_TTL_SECONDS / 60));
    try {
      if (target.channel === 'sms') {
        const [settings] = await tx.select({ senderId: tenantSettings.smsSenderId }).from(tenantSettings).limit(1);
        // Debits prepaid credits; soft-fails unpaid without revealing account existence.
        const r = await this.messaging.sendAuthSms({
          tenantId: target.tenantId,
          to: target.destination,
          message: text,
          senderId: settings?.senderId,
          messageClass: 'otp',
          relatedType: 'otp',
          relatedId: id,
        });
        if (!r.sent) this.logger.warn({ tenantId: target.tenantId, reason: r.reason }, 'OTP SMS not sent');
      } else {
        await this.messaging.sendEmailNow({ to: target.destination, subject, text }, { tenantId: target.tenantId, messageClass: 'otp' });
      }
    } catch (err) {
      // Log only: a delivery error must not prove the account exists.
      this.logger.error({ err, tenantId: target.tenantId }, 'OTP delivery failed');
    }
  }

  /**
   * Consumes the latest code for `customerId`. Expired / locked codes throw; a wrong code is
   * returned (not thrown) so the caller's transaction commits the attempt counter, then
   * `otpInvalid()` is thrown outside it.
   */
  async consume(tx: Tx, customerId: string, code: string): Promise<{ ok: true } | { ok: false; attemptsRemaining: number }> {
    const [otp] = await tx
      .select()
      .from(otpCodes)
      .where(and(eq(otpCodes.customerId, customerId), isNull(otpCodes.consumedAt)))
      .orderBy(desc(otpCodes.createdAt))
      .limit(1);
    if (!otp || otp.expiresAt < new Date()) throw badRequest('OTP_EXPIRED', 'This code has expired. Request a new one.');
    if (otp.attempts >= otp.maxAttempts) throw tooMany('Too many wrong attempts. Request a new code.');
    if (!safeEqualHex(otp.codeHash, hashToken(`${otp.id}:${code}`))) {
      const attempts = otp.attempts + 1;
      await tx
        .update(otpCodes)
        .set({ attempts, consumedAt: attempts >= otp.maxAttempts ? new Date() : null })
        .where(eq(otpCodes.id, otp.id));
      return { ok: false, attemptsRemaining: Math.max(0, otp.maxAttempts - attempts) };
    }
    await tx.update(otpCodes).set({ consumedAt: new Date() }).where(eq(otpCodes.id, otp.id));
    return { ok: true };
  }
}

export const otpInvalid = (attemptsRemaining: number) => badRequest('OTP_INVALID', 'Incorrect code', { attemptsRemaining });
