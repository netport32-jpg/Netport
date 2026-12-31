import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { env } from '../config/env';
import type { Tx } from '../database/database.service';
import { otpCodes, tenantSettings } from '../database/schema';
import { hashToken, randomDigits, safeEqualHex } from '../common/crypto';
import { badRequest } from '../common/errors';
import { MessagingService } from '../messaging/messaging.service';

export interface OtpTarget {
  tenantId: string;
  customerId: string;
  channel: 'sms' | 'email';
  destination: string;
  /** Gets the code by SMS when mail to `destination` does not arrive. */
  phone?: string;
}

/**
 * One-time codes for subscribers (login, captive-portal device claims). Codes are stored hashed
 * with their row id, rate limited per customer, single use, and attempt-capped.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(private readonly messaging: MessagingService) {}

  /**
   * Issues a code; `message(code, minutes)` is the text. Returns the delivery, which the caller runs
   * after its transaction commits, or null when this person was sent a code moments ago or too many
   * this hour. Callers answer the same either way: "please wait" would prove the account exists.
   */
  async issue(tx: Tx, target: OtpTarget, message: (code: string, minutes: number) => { text: string; subject: string }): Promise<(() => Promise<void>) | null> {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`otp:${target.customerId}`}, 0))`);
    const recent = await tx
      .select({ createdAt: otpCodes.createdAt })
      .from(otpCodes)
      .where(and(eq(otpCodes.customerId, target.customerId), gt(otpCodes.createdAt, sql`now() - interval '1 hour'`)))
      .orderBy(desc(otpCodes.createdAt));
    if (recent[0]) {
      const elapsed = (Date.now() - recent[0].createdAt.getTime()) / 1000;
      if (elapsed < env.OTP_RESEND_COOLDOWN_SECONDS) return null;
    }
    if (recent.length >= env.OTP_MAX_SENDS_PER_HOUR) return null;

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
    const [settings] = await tx.select({ senderId: tenantSettings.smsSenderId }).from(tenantSettings).limit(1);
    return () => this.deliver(target, { id, text, subject, senderId: settings?.senderId });
  }

  private async deliver(target: OtpTarget, m: { id: string; text: string; subject: string; senderId?: string | null }): Promise<void> {
    try {
      const bySms = target.channel === 'sms' ? target.destination : target.phone && !(await this.messaging.emailWorks(target.tenantId, target.destination)) ? target.phone : null;
      if (bySms) {
        // Debits prepaid credits; soft-fails unpaid without revealing account existence.
        const r = await this.messaging.sendAuthSms({
          tenantId: target.tenantId,
          to: bySms,
          message: m.text,
          senderId: m.senderId,
          messageClass: 'otp',
          relatedType: 'otp',
          relatedId: m.id,
        });
        if (!r.sent) this.logger.warn({ tenantId: target.tenantId, reason: r.reason }, 'OTP SMS not sent');
      } else {
        await this.messaging.sendEmailNow({ to: target.destination, subject: m.subject, text: m.text }, { tenantId: target.tenantId, messageClass: 'otp' });
      }
    } catch (err) {
      // Log only: a delivery error must not prove the account exists.
      this.logger.error({ err, tenantId: target.tenantId }, 'OTP delivery failed');
    }
  }

  /**
   * Consumes the latest code for `customerId`. False for a wrong, expired or used-up code (not
   * thrown, so the caller's transaction commits the attempt counter); the caller then throws
   * `otpInvalid()`, the same answer as for a number nobody has.
   */
  async consume(tx: Tx, customerId: string, code: string): Promise<boolean> {
    const [otp] = await tx
      .select()
      .from(otpCodes)
      .where(and(eq(otpCodes.customerId, customerId), isNull(otpCodes.consumedAt)))
      .orderBy(desc(otpCodes.createdAt))
      .limit(1)
      // One guess at a time, or parallel guesses would share one attempt.
      .for('update');
    if (!otp || otp.expiresAt < new Date() || otp.attempts >= otp.maxAttempts) return false;
    if (!safeEqualHex(otp.codeHash, hashToken(`${otp.id}:${code}`))) {
      const attempts = otp.attempts + 1;
      await tx
        .update(otpCodes)
        .set({ attempts, consumedAt: attempts >= otp.maxAttempts ? new Date() : null })
        .where(eq(otpCodes.id, otp.id));
      return false;
    }
    await tx.update(otpCodes).set({ consumedAt: new Date() }).where(eq(otpCodes.id, otp.id));
    return true;
  }
}

export const otpInvalid = () => badRequest('OTP_INVALID', 'That code is wrong or has expired. Check the latest one, or ask for a new code.');

/**
 * Public "send me a code / a link" forms answer after the same short time, whatever happened:
 * quick for an unknown person and slow while a provider sends would give the customer list away.
 * The work carries on after the answer; it must handle (or hand over) its own errors.
 */
export async function steadyAnswer(work: Promise<void> | undefined, onError: (err: unknown) => void = () => undefined): Promise<void> {
  work?.catch(onError);
  await new Promise<void>((resolve) => setTimeout(resolve, 300));
}
