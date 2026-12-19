import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config/env';
import { AppError, badRequest } from '../common/errors';

/**
 * Captcha-ready hook for password auth.
 * Pilot default: CAPTCHA_PROVIDER=none (no-op).
 * Production burst protection: set CAPTCHA_PROVIDER=turnstile + CAPTCHA_SECRET.
 */
@Injectable()
export class CaptchaService {
  private readonly logger = new Logger(CaptchaService.name);

  /** When true, clients should render a Turnstile widget using CAPTCHA_SITE_KEY. */
  isEnabled(): boolean {
    return env.CAPTCHA_PROVIDER !== 'none';
  }

  siteKey(): string | null {
    return this.isEnabled() ? (env.CAPTCHA_SITE_KEY ?? null) : null;
  }

  async verify(token: string | undefined | null, ip?: string): Promise<void> {
    if (env.CAPTCHA_PROVIDER === 'none') return;
    if (!token?.trim()) throw badRequest('CAPTCHA_REQUIRED', 'Complete the captcha and try again');

    if (env.CAPTCHA_PROVIDER === 'turnstile') {
      const secret = env.CAPTCHA_SECRET;
      if (!secret) throw badRequest('CAPTCHA_MISCONFIGURED', 'Captcha is enabled but not configured');
      try {
        const body = new URLSearchParams({
          secret,
          response: token.trim(),
          ...(ip ? { remoteip: ip } : {}),
        });
        const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
        });
        const data = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
        if (!data.success) {
          this.logger.warn({ errors: data['error-codes'], ip }, 'Turnstile verification failed');
          throw badRequest('CAPTCHA_INVALID', 'Captcha check failed. Refresh and try again.');
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        this.logger.error({ err }, 'Turnstile request failed');
        throw badRequest('CAPTCHA_UNAVAILABLE', 'Captcha service unavailable. Try again shortly.');
      }
    }
  }
}
