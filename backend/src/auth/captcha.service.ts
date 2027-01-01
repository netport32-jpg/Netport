import { Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';
import { env } from '../config/env';
import { badRequest, tooMany } from '../common/errors';
import { isCorsAllowedCustomDomain } from '../common/cors-custom-domains';
import { GuessesService } from './guesses.service';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const WAIT_MS = 4_000;
/** Forms let through for each address in 15 minutes while the check cannot work. */
export const WITHOUT_CHECK = 10;
/** Our own setup is wrong, or Cloudflare has a fault: not something the visitor can fix. */
const NOT_THE_VISITOR = new Set(['missing-input-secret', 'invalid-input-secret', 'bad-request', 'internal-error']);

/** One name for each form, also given to the widget on the page: a token from one form does not work on another. */
export type CaptchaForm = 'staff-login' | 'platform-login' | 'signup' | 'customer-login' | 'login-code' | 'new-request';

interface Verdict {
  success?: boolean;
  hostname?: string;
  action?: string;
  'error-codes'?: string[];
}

const hostOf = (url: string | undefined): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};

/** Cloudflare only answers on addresses that were added to the widget: ours always, an ISP's own once listed in CAPTCHA_HOSTS. */
function isCovered(host: string): boolean {
  const base = env.TENANT_BASE_DOMAIN?.toLowerCase();
  return env.CORS_ORIGINS.some((o) => hostOf(o) === host) || (!!base && (host === base || host.endsWith(`.${base}`))) || env.CAPTCHA_HOSTS.some((h) => h.toLowerCase() === host);
}

/**
 * Cloudflare Turnstile on public forms. Off until CAPTCHA_PROVIDER=turnstile. It must never be the
 * reason that nobody can sign in: when Cloudflare is down, our keys are wrong, or the page is on
 * an ISP's own address that was not added at Cloudflare, each address gets a few tries without it.
 */
@Injectable()
export class CaptchaService {
  private readonly logger = new Logger(CaptchaService.name);

  constructor(private readonly guesses: GuessesService) {}

  isEnabled(): boolean {
    return env.CAPTCHA_PROVIDER !== 'none';
  }

  /** What the page asking should show. */
  configFor(origin: string | undefined): { enabled: boolean; siteKey: string | null; provider: 'turnstile' | 'none' } {
    const host = hostOf(origin);
    const enabled = this.isEnabled() && !!env.CAPTCHA_SITE_KEY && (!host || isCovered(host));
    return { enabled, siteKey: enabled ? (env.CAPTCHA_SITE_KEY ?? null) : null, provider: enabled ? 'turnstile' : 'none' };
  }

  async verify(req: Request, token: string | undefined | null, form: CaptchaForm): Promise<void> {
    if (!this.isEnabled()) return;
    const host = hostOf(req.header('origin'));
    if (host && !isCovered(host) && isCorsAllowedCustomDomain(host)) return this.withoutCheck(form, `${host} is not in CAPTCHA_HOSTS`);

    const sent = token?.trim();
    // Without a token, still ask: if Cloudflare is down the page could not get one.
    const verdict = await this.ask(sent || 'none', req.ip);
    if (!verdict) return this.withoutCheck(form, 'Cloudflare cannot check');
    if (!sent) throw badRequest('CAPTCHA_REQUIRED', 'Complete the check that you are not a robot, then try again.');
    const from = verdict.hostname?.toLowerCase();
    const rightPage = !!from && isCovered(from) && (!host || from === host) && verdict.action === form;
    if (!verdict.success || !rightPage) {
      this.logger.warn({ form, errors: verdict['error-codes'], from, action: verdict.action }, 'Robot check refused');
      throw badRequest('CAPTCHA_INVALID', 'The check that you are not a robot did not pass. Try again.');
    }
  }

  /** Null when the check itself does not work. */
  private async ask(token: string, ip: string | undefined): Promise<Verdict | null> {
    try {
      const res = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: env.CAPTCHA_SECRET ?? '', response: token, ...(ip ? { remoteip: ip } : {}) }),
        signal: AbortSignal.timeout(WAIT_MS),
      });
      const verdict = (await res.json()) as Verdict;
      if (typeof verdict.success !== 'boolean') return null;
      const fault = verdict['error-codes']?.find((c) => NOT_THE_VISITOR.has(c));
      if (fault) this.logger.error({ fault }, 'Robot check cannot work: check CAPTCHA_SECRET in the server settings');
      return fault ? null : verdict;
    } catch (err) {
      this.logger.error({ err }, 'Cloudflare did not answer the robot check');
      return null;
    }
  }

  private async withoutCheck(form: CaptchaForm, why: string): Promise<void> {
    this.logger.warn({ form, why }, 'Robot check skipped');
    if (!(await this.guesses.allowance('robot-check', WITHOUT_CHECK))) throw tooMany('Too many tries. Wait 15 minutes, then try again.', 900);
  }
}
