import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { env } from '../config/env';
import type { Tx } from '../database/database.service';
import { customers, marketingConsentEvents, tenants, type ConsentSource } from '../database/schema';
import { tenantUrl } from '../tenancy/portal-url';
import { SmsRouter } from './gateways/sms-router.service';

export interface ConsentActor {
  type: 'staff' | 'customer' | 'system';
  id?: string | null;
}

/** Keywords subscribers reply with (English and Swahili). Matched on the first word only. */
export const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'ACHA', 'SIMAMISHA']);
export const START_WORDS = new Set(['START', 'UNSTOP', 'SUBSCRIBE', 'ANZA']);

/**
 * Marketing consent (§7.4, KICA Consumer Protection Regulations 2026): promotional messages only
 * to subscribers who opted in, every change kept with its source, and a working opt-out on each one.
 */
@Injectable()
export class ConsentService {
  constructor(private readonly router: SmsRouter) {}

  /** Changes consent inside the caller's tenant transaction. Returns false when nothing changed. */
  async set(tx: Tx, tenantId: string, customerId: string, granted: boolean, source: ConsentSource, actor: ConsentActor, note?: string | null): Promise<boolean> {
    const [row] = await tx
      .update(customers)
      .set({ marketingConsent: granted, marketingConsentAt: new Date(), marketingConsentSource: source })
      .where(and(eq(customers.id, customerId), eq(customers.marketingConsent, !granted), isNull(customers.deletedAt)))
      .returning({ id: customers.id });
    if (!row) return false;
    await tx.insert(marketingConsentEvents).values({
      tenantId,
      customerId,
      granted,
      source,
      actorType: actor.type,
      actorId: actor.id ?? null,
      note: note?.slice(0, 200) ?? null,
    });
    return true;
  }

  async history(tx: Tx, customerId: string) {
    const rows = await tx
      .select()
      .from(marketingConsentEvents)
      .where(eq(marketingConsentEvents.customerId, customerId))
      .orderBy(marketingConsentEvents.createdAt)
      .limit(100);
    return rows.map((r) => ({ granted: r.granted, source: r.source, actorType: r.actorType, note: r.note, at: r.createdAt.toISOString() }));
  }

  /**
   * The opt-out line on promotional SMS. "Reply STOP" only when a reply can actually reach us
   * (an inbound-capable gateway, or the platform inbound route); otherwise a link to the app.
   */
  async optOutFooter(tx: Tx, tenantId: string): Promise<string> {
    const marketingViaPlatform = await this.router.platformCarries(tenantId, 'marketing');
    const repliesReachUs = marketingViaPlatform ? !!env.SMS_INBOUND_TOKEN : await this.router.hasInbound(tenantId);
    if (repliesReachUs) return 'Reply STOP to opt out';
    const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId));
    return `Opt out: ${tenantUrl(t?.slug ?? '', '/app/profile')}`;
  }
}
