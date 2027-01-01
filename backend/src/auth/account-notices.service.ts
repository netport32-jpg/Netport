import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { currentStore } from '../common/context';
import { DatabaseService } from '../database/database.service';
import { customers, platformUsers, staffUsers, tenants, type PrincipalType } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { describeDevice } from './device';

export interface AccountRef {
  type: PrincipalType;
  id: string;
  tenantId: string | null;
}

const CHANGES = {
  password: { subject: 'Your password was changed', what: 'The password for your account was just changed.' },
  two_step_added: { subject: 'A two-step sign-in method was added', what: 'A new two-step sign-in method was just added to your account.' },
  two_step_removed: { subject: 'A two-step sign-in method was removed', what: 'A two-step sign-in method was just removed from your account.' },
  two_step_reset: { subject: 'Your two-step sign-in was reset', what: 'An administrator just reset the two-step sign-in of your account. You set it up again the next time you sign in.' },
  recovery_codes: { subject: 'New recovery codes were made', what: 'New recovery codes were just made for your account. The old ones no longer work.' },
  sign_in_address: { subject: 'Your sign-in details were changed', what: 'The email or phone number you use to sign in was just changed.' },
} as const;
export type AccountChange = keyof typeof CHANGES;

/**
 * Emails a person when the way into their account changes, or when someone keeps guessing. Never
 * holds up or fails what they were doing. Resellers have no email address.
 */
@Injectable()
export class AccountNoticesService {
  private readonly logger = new Logger(AccountNoticesService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
  ) {}

  /** `to`: the address used until now, when the change is the address itself. */
  async changed(who: AccountRef, change: AccountChange, to?: string): Promise<void> {
    await this.send(who, CHANGES[change].subject, (name) => this.changeText(who, change, name), undefined, to);
  }

  private changeText(who: AccountRef, change: AccountChange, name: string): string {
    const store = currentStore();
    const help =
      who.type === 'subscriber'
        ? `If it wasn't, contact ${name} straight away.`
        : `If it wasn't, use "Forgot password?" on the sign-in page now, then open Sign-in & security and sign out every other device.`;
    return `${CHANGES[change].what}\n\nAccount: ${name}\nDevice: ${describeDevice(store?.userAgent)}\nIP address: ${store?.ip ?? 'unknown'}\nTime: ${nairobi()} (Nairobi)\n\nIf this was you, there's nothing to do.\n\n${help}`;
  }

  /** Too many wrong passwords. The sign-in page says nothing, so that strangers learn nothing. At most one an hour. */
  async guessing(who: AccountRef): Promise<void> {
    await this.send(
      who,
      'Sign-in paused after wrong passwords',
      () =>
        `Someone entered the wrong password for your NetPort account several times, from IP address ${currentStore()?.ip ?? 'unknown'}. We stopped accepting tries from there for up to 15 minutes, even with the right password.\n\n` +
        `If this was you, wait 15 minutes, or use "Forgot password?" on the sign-in page to get in now.\n\nIf it wasn't, your password still works for you and was not guessed. There's nothing to do unless these emails keep coming.`,
      'guessing',
    );
  }

  /** Wrong codes after the right password: the password itself is known to someone. */
  async codeGuessing(who: AccountRef): Promise<void> {
    await this.send(
      who,
      'Sign-in paused after wrong codes',
      () =>
        `Someone entered the right password for your NetPort account, then several wrong two-step codes. IP address: ${currentStore()?.ip ?? 'unknown'}. We stopped sign-in to your account for 15 minutes.\n\n` +
        `If this was you, wait 15 minutes and use the newest code in your app, or a recovery code.\n\nIf it wasn't, someone knows your password. Use "Forgot password?" on the sign-in page to change it now.`,
      'codes',
    );
  }

  private async send(who: AccountRef, subject: string, text: (name: string) => string, onceAnHour?: string, to?: string): Promise<void> {
    try {
      const a = await this.find(who);
      const address = to ?? a?.email;
      if (!a || !address) return;
      const jobId = onceAnHour ? `${onceAnHour}-${who.id}-${Math.floor(Date.now() / 3_600_000)}` : undefined;
      await this.messaging.queueEmail(
        { to: address, subject: `${subject} (${a.name})`, text: text(a.name) },
        jobId,
        { tenantId: who.tenantId, messageClass: who.type === 'subscriber' ? 'other' : 'staff', ...(who.type === 'subscriber' ? {} : { brand: 'netport' as const }), urgent: true },
      );
    } catch (err) {
      this.logger.warn({ err }, 'Account notice not sent');
    }
  }

  private async find(who: AccountRef): Promise<{ email: string | null; name: string } | undefined> {
    if (who.type === 'platform_owner') {
      const [u] = await this.db.asSystem((tx) => tx.select({ email: platformUsers.email }).from(platformUsers).where(eq(platformUsers.id, who.id)));
      return u && { email: u.email, name: 'NetPort Platform' };
    }
    if (who.type === 'reseller' || !who.tenantId) return undefined;
    const table = who.type === 'staff' ? staffUsers : customers;
    const [u] = await this.db.withTenant(who.tenantId, (tx) => tx.select({ email: table.email, name: tenants.name }).from(table).innerJoin(tenants, eq(tenants.id, table.tenantId)).where(eq(table.id, who.id)));
    return u;
  }
}

const nairobi = () => new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' });
