import { Body, Controller, Get, Post, Put } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { forbidden, unprocessable } from '../common/errors';
import { zBody } from '../common/zod.pipe';
import { randomChars } from '../common/crypto';
import { DatabaseService } from '../database/database.service';
import { tenantSettings, tenantCounters } from '../database/schema';
import { patternProblems, renderPassword, renderUsername } from '../network/credentials/username-policy';

const credentialPolicy = z
  .object({
    pattern: z.string().trim().min(1).max(64),
    prefix: z.string().trim().regex(/^[A-Za-z0-9._-]{0,12}$/, 'Up to 12 letters, numbers, . _ -'),
    passwordMode: z.enum(['numeric', 'alnum', 'same_as_username']),
    passwordLength: z.coerce.number().int().min(4).max(32),
  })
  .strict()
  .superRefine((p, ctx) => {
    for (const message of patternProblems(p.pattern)) ctx.addIssue({ code: 'custom', path: ['pattern'], message });
    if (p.passwordMode === 'numeric' && p.passwordLength < 6) ctx.addIssue({ code: 'custom', path: ['passwordLength'], message: 'Numeric passwords need at least 6 digits' });
  });

const policiesSchema = z
  .object({
    planChange: z.object({ upgrade: z.enum(['prorate_now', 'restart_now', 'next_renewal']), downgrade: z.enum(['next_renewal', 'restart_now']) }).strict().optional(),
    usernames: z.object({ pppoe: credentialPolicy, hotspot: credentialPolicy }).strict().optional(),
  })
  .strict();
const previewSchema = z.object({ type: z.enum(['pppoe', 'hotspot']), policy: credentialPolicy }).strict();

const SAMPLES = [
  { accountNumber: 'ISP1042', phone: '254712345678', fullName: 'Grace Wanjiku', siteName: 'Kasarani' },
  { accountNumber: 'ISP1043', phone: '254722000111', fullName: 'Brian Otieno', siteName: 'Roysambu North Tower' },
  { accountNumber: 'ISP1044', phone: '254733555999', fullName: 'Amina Hassan', siteName: null },
];

/** How packages change (§27) and how service usernames/passwords are made (§24). */
@Controller('tenant/service-policies')
export class ServicePoliciesController {
  constructor(private readonly db: DatabaseService) {}

  @RequirePermissions('settings.manage')
  @Get()
  async get(@CurrentStaff() s: StaffPrincipal) {
    const [row] = await this.db.tx((tx) =>
      tx.select({ planChange: tenantSettings.planChangePolicy, usernames: tenantSettings.usernamePolicies }).from(tenantSettings).where(eq(tenantSettings.tenantId, s.tenantId)),
    );
    return row;
  }

  @RequirePermissions('settings.manage')
  @Audit('settings.service_policies', 'tenant_settings')
  @Put()
  async set(@CurrentStaff() s: StaffPrincipal, @Body(zBody(policiesSchema)) b: z.infer<typeof policiesSchema>) {
    // Switching customers down immediately (with credit) changes money owed: owner decision only.
    if (b.planChange?.downgrade === 'restart_now' && !s.isOwner) throw forbidden('Only the account owner can allow immediate downgrades.', 'OWNER_ONLY');
    await this.db.tx((tx) =>
      tx
        .update(tenantSettings)
        .set({ ...(b.planChange ? { planChangePolicy: b.planChange } : {}), ...(b.usernames ? { usernamePolicies: b.usernames } : {}) })
        .where(eq(tenantSettings.tenantId, s.tenantId)),
    );
    return this.get(s);
  }

  /** Example usernames/passwords for a draft policy (the next sequence numbers are not consumed). */
  @RequirePermissions('settings.manage')
  @Post('username-preview')
  async preview(@CurrentStaff() s: StaffPrincipal, @Body(zBody(previewSchema)) b: z.infer<typeof previewSchema>) {
    const [counter] = await this.db.tx((tx) =>
      tx.select({ value: tenantCounters.value }).from(tenantCounters).where(and(eq(tenantCounters.tenantId, s.tenantId), eq(tenantCounters.key, `username:${b.type}`))),
    );
    const next = (counter?.value ?? 0) + 1;
    try {
      return {
        samples: SAMPLES.map((f, i) => {
          const username = renderUsername(b.policy, { ...f, seq: next + i }, randomChars);
          return { username, password: renderPassword(b.policy, username, randomChars) };
        }),
        warning: b.policy.passwordMode === 'same_as_username' ? 'Anyone who knows a username can log in. Not recommended.' : null,
      };
    } catch (err) {
      throw unprocessable('USERNAME_POLICY_INVALID', (err as Error).message);
    }
  }
}
