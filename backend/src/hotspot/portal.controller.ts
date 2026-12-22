import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ClientThrottle } from '../common/throttle/client-throttle';
import { z } from 'zod';
import { Public } from '../common/decorators';
import { zBody, zPhone } from '../common/zod.pipe';
import { isHexBytes, normalizeMac } from './chap';
import { PortalService } from './portal.service';

const mac = z
  .string()
  .trim()
  .max(40)
  .transform((v, ctx) => {
    const m = normalizeMac(v);
    if (!m) ctx.addIssue({ code: 'custom', message: 'Invalid device address' });
    return m ?? '';
  });
const optionalMac = z.union([z.literal('').transform(() => null), mac]).optional().transform((v) => v || null);
const ip = z.union([z.ipv4(), z.literal('')]).optional().transform((v) => v || null);
// RouterOS chap-id is 1 byte, chap-challenge 16; the router page sends both hex-encoded.
const chap = {
  chapId: z.string().refine((v) => isHexBytes(v, 4), 'Invalid CHAP id').optional(),
  chapChallenge: z.string().refine((v) => isHexBytes(v, 64), 'Invalid CHAP challenge').optional(),
};
const token = z.string().regex(/^[A-Za-z0-9_-]{20,128}$/);

const configQuery = z.object({ mac: optionalMac }).strict();
const purchaseBody = z
  .object({
    phone: zPhone,
    planId: z.uuid(),
    mac: optionalMac,
    ip,
    idempotencyKey: z.string().trim().regex(/^[A-Za-z0-9_-]{8,80}$/),
    voucherCode: z.string().trim().min(2).max(40).optional(),
    /** Ticked "send me offers" on the portal (never pre-ticked). */
    marketingConsent: z.boolean().optional(),
    /** From `claim/verify`: proves the phone when no M-Pesa prompt will. */
    verifiedToken: token.optional(),
  })
  .strict();
const statusBody = z.object({ token, ...chap }).strict();
const removeBody = z.object({ token, deviceId: z.uuid(), ...chap }).strict();
const claimBody = z.object({ phone: zPhone }).strict();
const verifyBody = z.object({ phone: zPhone, code: z.string().regex(/^\d{6}$/), mac: optionalMac, ip, ...chap }).strict();
const connectBody = z.object({ mac, ...chap }).strict();
const voucherBody = z
  .object({ code: z.string().trim().min(4).max(40), pin: z.string().trim().regex(/^\d{4,8}$/).optional(), mac, ip, ...chap })
  .strict();

/**
 * Captive portal API (public; the router id fixes the ISP). Limits count per
 * device or phone number first: everyone on a hotspot shares one public IP.
 */
@Public()
@Controller('portal')
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @ClientThrottle(60, 2_000)
  @Get(':nasId/config')
  config(@Param('nasId', ParseUUIDPipe) nasId: string, @Query(zBody(configQuery)) q: z.infer<typeof configQuery>) {
    return this.portal.config(nasId, q.mac);
  }

  @ClientThrottle(10, 200)
  @Post(':nasId/purchase')
  purchase(@Param('nasId', ParseUUIDPipe) nasId: string, @Body(zBody(purchaseBody)) b: z.infer<typeof purchaseBody>) {
    return this.portal.purchase(nasId, b);
  }

  @ClientThrottle(120, 6_000)
  @HttpCode(200)
  @Post('session/status')
  status(@Body(zBody(statusBody)) b: z.infer<typeof statusBody>) {
    return this.portal.status(b.token, b);
  }

  @ClientThrottle(10, 100)
  @HttpCode(200)
  @Post('session/remove-device')
  removeDevice(@Body(zBody(removeBody)) b: z.infer<typeof removeBody>) {
    return this.portal.removeDevice(b.token, b.deviceId, b);
  }

  @ClientThrottle(5, 60)
  @HttpCode(200)
  @Post(':nasId/claim')
  claim(@Param('nasId', ParseUUIDPipe) nasId: string, @Body(zBody(claimBody)) b: z.infer<typeof claimBody>) {
    return this.portal.claimStart(nasId, b.phone);
  }

  @ClientThrottle(10, 200)
  @HttpCode(200)
  @Post(':nasId/claim/verify')
  verify(@Param('nasId', ParseUUIDPipe) nasId: string, @Body(zBody(verifyBody)) b: z.infer<typeof verifyBody>) {
    return this.portal.claimVerify(nasId, b, b);
  }

  /** Voucher redemption. Throttled per device; the lockout also counts per device and router. */
  @ClientThrottle(15, 200)
  @HttpCode(200)
  @Post(':nasId/voucher')
  voucher(@Param('nasId', ParseUUIDPipe) nasId: string, @Body(zBody(voucherBody)) b: z.infer<typeof voucherBody>) {
    return this.portal.redeemVoucher(nasId, b, b);
  }

  @ClientThrottle(20, 1_000)
  @HttpCode(200)
  @Post(':nasId/connect')
  connect(@Param('nasId', ParseUUIDPipe) nasId: string, @Body(zBody(connectBody)) b: z.infer<typeof connectBody>) {
    return this.portal.connect(nasId, b.mac, b);
  }
}
