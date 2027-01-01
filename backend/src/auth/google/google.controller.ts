import { Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { hashToken, randomToken } from '../../common/crypto';
import { CurrentStaff, Principals, Public } from '../../common/decorators';
import type { StaffPrincipal } from '../../common/principal';
import { ClientThrottle } from '../../common/throttle/client-throttle';
import { zBody, zSlug } from '../../common/zod.pipe';
import { env } from '../../config/env';
import { respondWithOutcome } from '../sign-in.response';
import { GoogleService } from './google.service';

/** Ties a trip to Google to one browser. On the API's own address, so it also works for ISPs' own domains. */
const BROWSER_COOKIE = 'np_google';
const secret = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/);
const password = z.string().min(1).max(128).optional();

const startSchema = z.object({ pageSecret: secret, tenantSlug: zSlug.optional(), inviteToken: z.string().min(20).max(200).optional() }).strict();
const connectSchema = z.object({ pageSecret: secret, password }).strict();
const finishSchema = z.object({ code: secret, pageSecret: secret }).strict();
const disconnectSchema = z.object({ password }).strict();
const text = z.string().max(4096).optional().catch(undefined);
/** Google adds more (scope, authuser, prompt): ignored. */
const callbackSchema = z.object({ state: text, code: text, error: text });
const goSchema = z.object({ token: z.string().max(200).catch('') });

@Controller('auth/google')
export class GoogleController {
  constructor(private readonly google: GoogleService) {}

  @Public()
  @Get('config')
  config() {
    return { enabled: this.google.enabled };
  }

  /** Signing in, or accepting an invitation. Answers with the address to open next. */
  @Public()
  @ClientThrottle(20, 60)
  @Post('start')
  @HttpCode(200)
  start(@Body(zBody(startSchema)) b: z.infer<typeof startSchema>) {
    return this.google.startSignIn({ pageHash: hashToken(b.pageSecret), tenantSlug: b.tenantSlug, inviteToken: b.inviteToken });
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('go')
  async go(@Req() req: Request, @Res() res: Response, @Query(zBody(goSchema)) q: z.infer<typeof goSchema>) {
    // Two tabs may be on their way at once: keep the key this browser has.
    const key = this.browserKey(req) ?? randomToken(32);
    res.cookie(BROWSER_COOKIE, key, { httpOnly: true, secure: env.COOKIE_SECURE, sameSite: 'lax', path: '/auth/google', maxAge: 15 * 60_000 });
    this.redirect(res, await this.google.go(q.token, key));
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('callback')
  async callback(@Req() req: Request, @Res() res: Response, @Query(zBody(callbackSchema)) q: z.infer<typeof callbackSchema>) {
    this.redirect(res, await this.google.returned(q, this.browserKey(req)));
  }

  @Public()
  @ClientThrottle(20, 60)
  @Post('finish')
  @HttpCode(200)
  async finish(@Res({ passthrough: true }) res: Response, @Body(zBody(finishSchema)) b: z.infer<typeof finishSchema>) {
    return respondWithOutcome(res, await this.google.finishSignIn(b.code, b.pageSecret));
  }

  // ----------------------------------------------------------------- signed in: Sign-in & security

  @Principals('staff')
  @Get('account')
  account(@CurrentStaff() s: StaffPrincipal) {
    return this.google.overview(s);
  }

  @Principals('staff')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('connect')
  @HttpCode(200)
  connect(@CurrentStaff() s: StaffPrincipal, @Body(zBody(connectSchema)) b: z.infer<typeof connectSchema>) {
    return this.google.startConnect(s, { pageHash: hashToken(b.pageSecret), password: b.password });
  }

  @Principals('staff')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('connect/finish')
  @HttpCode(200)
  finishConnect(@CurrentStaff() s: StaffPrincipal, @Body(zBody(finishSchema)) b: z.infer<typeof finishSchema>) {
    return this.google.finishConnect(s, b.code, b.pageSecret);
  }

  @Principals('staff')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('disconnect')
  @HttpCode(200)
  disconnect(@CurrentStaff() s: StaffPrincipal, @Body(zBody(disconnectSchema)) b: z.infer<typeof disconnectSchema>) {
    return this.google.disconnect(s, b.password);
  }

  private browserKey(req: Request): string | undefined {
    const v: unknown = (req.cookies as Record<string, unknown> | undefined)?.[BROWSER_COOKIE];
    return typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : undefined;
  }

  private redirect(res: Response, url: string) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.redirect(302, url);
  }
}
