import { Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { messageTemplates, tenantCollectionAccounts, type subscriptions } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { TemplatesService, type TemplateVars } from '../messaging/templates.service';
import { BillingService } from './billing.service';

/** How far off the expiry is: the same day, tomorrow, or in three days. */
export type ReminderWindow = '0d' | '1d' | '3d';

export interface ReminderTarget {
  sub: typeof subscriptions.$inferSelect;
  phone: string;
  fullName: string;
  accountNumber: string;
  planName: string | null;
}

export const nairobiDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(d);
export const nairobiHuman = (d: Date) =>
  new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);

/**
 * Renewal reminders: the automatic 3-day / 1-day ones from the billing cycle and the "remind
 * everyone expiring today" button on the Today screen send the same templated message.
 */
@Injectable()
export class RenewalRemindersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly messaging: MessagingService,
    private readonly templates: TemplatesService,
  ) {}

  async paybillCode(tenantId: string): Promise<string> {
    const [paybill] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ shortcode: tenantCollectionAccounts.shortcode })
        .from(tenantCollectionAccounts)
        .where(and(eq(tenantCollectionAccounts.tenantId, tenantId), eq(tenantCollectionAccounts.isActive, true)))
        .orderBy(desc(tenantCollectionAccounts.isDefault))
        .limit(1),
    );
    return paybill?.shortcode ?? '';
  }

  eventFor(window: ReminderWindow) {
    if (window === '0d') return 'expiry_today' as const;
    return window === '1d' ? ('renewal_reminder_1d' as const) : ('renewal_reminder_3d' as const);
  }

  vars(t: ReminderTarget, amountDue: number, paybill: string): TemplateVars {
    return {
      name: t.fullName.split(/\s+/)[0] ?? t.fullName,
      plan: t.planName ?? 'your plan',
      amount: amountDue.toLocaleString('en-KE'),
      account: t.accountNumber,
      paybill,
      due_date: nairobiHuman(t.sub.expiresAt!),
    };
  }

  /** Sends one reminder unless nothing is owed or this one (dedupe key) went already. */
  async remind(tenantId: string, t: ReminderTarget, window: ReminderWindow, paybill: string, dedupeKey?: string): Promise<boolean> {
    const { due } = await this.db.withTenant(tenantId, (tx) => this.billing.amountDue(tx, t.sub.customerId));
    if (due === 0) return false;
    return this.messaging.notifyTemplated({
      tenantId,
      customerId: t.sub.customerId,
      eventKey: this.eventFor(window),
      vars: this.vars(t, due, paybill),
      href: '/app/subscription',
      dedupeKey: dedupeKey ?? `expiry:${t.sub.id}:${nairobiDate(t.sub.expiresAt!)}:${window}`,
      smsTo: t.phone,
    });
  }

  /** The SMS text one of these customers would get, for a cost estimate before sending. */
  async sampleSms(tenantId: string, t: ReminderTarget, window: ReminderWindow, paybill: string): Promise<string> {
    const event = this.eventFor(window);
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ channel: messageTemplates.channel, body: messageTemplates.body })
        .from(messageTemplates)
        .where(and(eq(messageTemplates.tenantId, tenantId), eq(messageTemplates.eventKey, event), eq(messageTemplates.active, true))),
    );
    const { due } = await this.db.withTenant(tenantId, (tx) => this.billing.amountDue(tx, t.sub.customerId));
    return this.templates.resolveBodies(event, this.vars(t, due || 1500, paybill), rows).smsBody;
  }
}
