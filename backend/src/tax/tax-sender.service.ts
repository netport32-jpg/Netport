import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { AlertsService } from '../alerts/alerts.service';
import { decryptSecret } from '../common/crypto';
import { scrubText } from '../common/scrub';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { taxDocuments, taxSellers, taxStage, type TaxEnvironment } from '../database/schema';
import { PracticeKra } from './practice-kra';
import { TaxAccess } from './tax-access.service';
import { TaxPlanner, type Seller, type TaxDoc } from './tax-planner.service';
import { isTestUrl, TaxDocumentRefused, TaxKeyRefused, TaxNumberTaken, TaxProvider, TaxProviderDown, type TaxAnswer, type TaxKey, type TaxSale } from './tax-provider';
import { addDays, askAgainAfter, FIRST_WEEK_MS, kenyaDay, kenyaMidnight, retryAfter } from './tax-rules';

const CLAIM_MS = 3 * 60_000;
const AT_ONCE = 5;
const MAX_PER_TURN = 200;
const TURN_MS = 45_000;
/** Failures in a row, over an hour together, before NetPort's own people hear of it. */
const TELL_AFTER = 7;

type Result = 'done' | 'later' | 'stop';

/**
 * Hands the waiting documents to the provider and collects KRA's answer. Made so that a crash, a lost
 * answer or a second server never sends the same document twice: before sending, the row says "unsure",
 * and an unsure document is first looked up by its number.
 */
@Injectable()
export class TaxSender {
  private readonly logger = new Logger(TaxSender.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly planner: TaxPlanner,
    private readonly access: TaxAccess,
    private readonly provider: TaxProvider,
    private readonly practice: PracticeKra,
    private readonly alerts: AlertsService,
  ) {}

  /** Every minute: what is missing is planned, what waits is sent. One seller's trouble never stops another. */
  async tick(now = new Date()): Promise<{ sellers: number; planned: number; handled: number }> {
    const sellers = await this.access.openSellers();
    const total = { sellers: sellers.length, planned: 0, handled: 0 };
    for (let i = 0; i < sellers.length; i += AT_ONCE) {
      await Promise.all(
        sellers.slice(i, i + AT_ONCE).map(async (s) => {
          try {
            total.planned += await this.planner.plan(s);
            total.handled += await this.deliver(s.id, now);
          } catch (err) {
            this.logger.error({ sellerId: s.id, tenantId: s.tenantId, err: scrubText((err as Error).message) }, 'Tax documents of one seller failed');
          }
        }),
      );
    }
    return total;
  }

  private async load(sellerId: string): Promise<{ seller: Seller; paused: boolean; limit: number } | null> {
    const [row] = await this.db.asSystem((tx) => tx.select({ seller: taxSellers, g: taxStage }).from(taxSellers).innerJoin(taxStage, eq(taxStage.id, 'main')).where(eq(taxSellers.id, sellerId)));
    return row ? { seller: row.seller, paused: row.g.paused, limit: row.g.firstWeekLimit } : null;
  }

  keyOf(s: Seller, runId?: string): { provider: TaxProvider; key: TaxKey } | null {
    if (s.kind === 'practice') return runId ? { provider: this.practice, key: { environment: 'practice', key: runId } } : null;
    if (!s.apiKeyEnc || !s.environment) return null;
    return { provider: this.provider, key: { environment: s.environment, key: decryptSecret(s.apiKeyEnc, s.tenantId) } };
  }

  /** Works through one seller's queue until it is empty, something stops it, or its turn is over. */
  async deliver(sellerId: string, now = new Date(), opts: { runId?: string; max?: number } = {}): Promise<number> {
    const state = await this.load(sellerId);
    if (!state) return 0;
    const { seller } = state;
    if (seller.kind !== 'practice' && state.paused) return 0;
    if (seller.restUntil && seller.restUntil > now) return 0;
    const link = this.keyOf(seller, opts.runId);
    if (!link) return 0;
    const environment: TaxEnvironment = link.key.environment;
    const started = Date.now();
    let handled = 0;
    while (handled < (opts.max ?? MAX_PER_TURN) && Date.now() - started < TURN_MS) {
      const claimed = await this.claim(seller, environment, now, state.limit, opts.runId);
      if (!claimed) break;
      handled++;
      const result = await this.handle(seller, link, claimed, now);
      if (result === 'stop') break;
      // A pause must hold at once, also in the middle of a long queue.
      if (handled % 10 === 0 && seller.kind !== 'practice' && (await this.load(sellerId))?.paused) break;
    }
    return handled;
  }

  /** Real documents that may still go out today: none before NetPort looked at the first one, few in the first week. */
  private async room(tx: Tx, s: Seller, now: Date, limit: number): Promise<number> {
    if (!s.firstApprovedAt) return 0;
    if (now.getTime() - s.firstApprovedAt.getTime() > FIRST_WEEK_MS) return Infinity;
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(taxDocuments)
      .where(and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.environment, 'live'), gte(taxDocuments.firstSentAt, kenyaMidnight(kenyaDay(now)))));
    return limit - n;
  }

  /** Takes one due document. It is marked "unsure" here, in its own transaction, before anything is sent. */
  private claim(s: Seller, environment: TaxEnvironment, now: Date, limit: number, runId?: string): Promise<(TaxDoc & { wasUnsure: boolean; original: TaxDoc | null }) | null> {
    return this.planner.scope(s, async (tx) => {
      const mayStart = environment !== 'live' || (await this.room(tx, s, now, limit)) > 0;
      const [d] = await tx
        .select()
        .from(taxDocuments)
        .where(
          and(
            eq(taxDocuments.sellerId, s.id),
            eq(taxDocuments.environment, environment),
            runId ? eq(taxDocuments.runId, runId) : undefined,
            // One that was begun is always finished; a new one needs room.
            mayStart ? inArray(taxDocuments.status, ['waiting', 'sent']) : or(eq(taxDocuments.status, 'sent'), and(eq(taxDocuments.status, 'waiting'), eq(taxDocuments.unsure, true))),
            lte(taxDocuments.nextTryAt, now),
            or(isNull(taxDocuments.claimedUntil), lte(taxDocuments.claimedUntil, now)),
            // A credit note follows its invoice, never the other way round.
            sql`(${taxDocuments.originalId} is null or exists (select 1 from tax_documents o where o.id = ${taxDocuments.originalId} and o.status = 'accepted'))`,
            // Kenya is three hours ahead of the provider's clock.
            sql`(${taxDocuments.soldAt} at time zone 'Africa/Nairobi')::date <= (${now}::timestamptz at time zone 'UTC')::date`,
          ),
        )
        .orderBy(asc(taxDocuments.soldAt), asc(taxDocuments.number))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!d) return null;
      const sending = d.status === 'waiting';
      await tx
        .update(taxDocuments)
        .set({ claimedUntil: new Date(now.getTime() + CLAIM_MS), tries: d.tries + 1, ...(sending ? { unsure: true, firstSentAt: d.firstSentAt ?? now } : {}) })
        .where(eq(taxDocuments.id, d.id));
      const [original] = d.originalId ? await tx.select().from(taxDocuments).where(eq(taxDocuments.id, d.originalId)) : [];
      return { ...d, tries: d.tries + 1, firstSentAt: d.firstSentAt ?? now, wasUnsure: d.unsure, original: original ?? null };
    });
  }

  toSale(s: Seller, d: TaxDoc, original: TaxDoc | null): TaxSale {
    return {
      number: d.number,
      kind: d.kind,
      saleDate: kenyaDay(d.soldAt),
      payCode: d.payCode,
      buyer: d.buyerPin ? { name: d.buyerName, pin: d.buyerPin } : null,
      line: { key: d.lineKey, name: d.description, classCode: d.classCode!, taxCode: d.taxCode! },
      priceCents: d.priceCents,
      discountCents: d.discountCents,
      amountCents: d.amountCents,
      taxCents: d.taxCents!,
      callbackUrl: s.kind === 'practice' ? null : `${env.API_PUBLIC_URL.replace(/\/$/, '')}/webhooks/tax/${s.callbackToken}`,
      original: original ? { providerId: original.providerId!, whole: d.amountCents === original.amountCents } : null,
    };
  }

  private async handle(s: Seller, link: { provider: TaxProvider; key: TaxKey }, d: TaxDoc & { wasUnsure: boolean; original: TaxDoc | null }, now: Date): Promise<Result> {
    const { provider, key } = link;
    // A day earlier: the provider may count days by another clock.
    const look = async () => {
      const found = await provider.find(key, d.number, d.kind, addDays(kenyaDay(d.firstSentAt!), -1), now);
      // The refusal we know of already is not an answer to this try.
      return found?.state === 'refused' && found.providerId === d.providerId ? null : found;
    };
    try {
      let answer: TaxAnswer | null = null;
      if (d.status === 'sent') answer = await provider.get(key, d.providerId!, now);
      else if (d.wasUnsure) answer = await look();
      if (!answer) {
        try {
          answer = await provider.send(key, this.toSale(s, d, d.original), now);
        } catch (err) {
          if (!(err instanceof TaxNumberTaken)) throw err;
          answer = await look();
          if (!answer) throw new TaxProviderDown('The provider has this number but does not show it', true);
        }
      }
      await this.save(s, d, answer, now);
      if (s.failedTries || s.connectionProblem || s.restUntil) await this.working(s);
      return 'done';
    } catch (err) {
      if (err instanceof TaxDocumentRefused) {
        await this.set(s, d.id, { status: 'refused', problem: err.message, unsure: false, claimedUntil: null });
        return 'done';
      }
      if (err instanceof TaxKeyRefused) {
        await this.set(s, d.id, { unsure: d.wasUnsure, claimedUntil: null, nextTryAt: new Date(now.getTime() + retryAfter(d.tries)) });
        await this.rest(s, now, 'The provider no longer accepts the key. Make a new one with the provider and connect again.');
        return 'stop';
      }
      const down = err instanceof TaxProviderDown ? err : new TaxProviderDown(scrubText((err as Error).message).slice(0, 200), true);
      if (!(err instanceof TaxProviderDown)) this.logger.error({ documentId: d.id, err: scrubText((err as Error).message) }, 'Unexpected answer about a tax document');
      await this.set(s, d.id, {
        ...(d.status === 'waiting' ? { unsure: d.wasUnsure || down.unsure } : {}),
        claimedUntil: null,
        nextTryAt: new Date(now.getTime() + retryAfter(d.tries)),
      });
      await this.rest(s, now, null);
      return 'stop';
    }
  }

  private set(s: Seller, id: string, values: Partial<typeof taxDocuments.$inferInsert>) {
    return this.planner.scope(s, (tx) => tx.update(taxDocuments).set(values).where(eq(taxDocuments.id, id)));
  }

  private async save(s: Seller, d: TaxDoc, a: TaxAnswer, now: Date): Promise<void> {
    const common = { claimedUntil: null, unsure: false, providerId: a.providerId };
    if (a.state === 'refused') return void (await this.set(s, d.id, { ...common, status: 'refused', problem: a.problem ?? 'KRA refused it.' }));
    if (a.state === 'sent') return void (await this.set(s, d.id, { ...common, status: 'sent', problem: null, nextTryAt: new Date(now.getTime() + askAgainAfter(now.getTime() - (d.firstSentAt ?? now).getTime())) }));
    const test = isTestUrl(a.kra?.url);
    if (d.environment === 'live' && test) {
      // The key belongs to KRA's test system: what it accepted there counts for nothing.
      await this.set(s, d.id, { ...common, providerId: null, status: 'refused', problem: 'The connected key belongs to the test system. Connect the live key, then send it again.' });
      await this.db.asSystem((tx) => tx.update(taxSellers).set({ environment: 'test', connectionProblem: 'The connected key belongs to the test system, so nothing real is sent. Connect the live key.', connectionProblemAt: now }).where(eq(taxSellers.id, s.id)));
      return;
    }
    await this.planner.scope(s, async (tx) => {
      await tx
        .update(taxDocuments)
        .set({
          ...common,
          status: 'accepted',
          problem: null,
          acceptedAt: now,
          kraNumber: a.kra?.number,
          kraSerial: a.kra?.serial,
          kraSignature: a.kra?.signature,
          kraInternal: a.kra?.internal,
          kraUrl: a.kra?.url,
          // A cent may be lost in the provider's rounding.
          amountDiffers: a.amountCents !== undefined && Math.abs(a.amountCents - d.amountCents) > 2,
        })
        .where(eq(taxDocuments.id, d.id));
      if (d.environment === 'live' && !s.firstLiveAt) {
        await tx.update(taxSellers).set({ firstLiveAt: now }).where(and(eq(taxSellers.id, s.id), isNull(taxSellers.firstLiveAt)));
        s.firstLiveAt = now;
      }
    });
  }

  /** No answer: this seller rests, longer each time, and the queue stays as it is. */
  private async rest(s: Seller, now: Date, problem: string | null) {
    const tries = s.failedTries + 1;
    s.failedTries = tries;
    await this.db.asSystem((tx) =>
      tx
        .update(taxSellers)
        .set({
          failedTries: tries,
          restUntil: new Date(now.getTime() + (problem ? 3_600_000 : retryAfter(tries))),
          ...(problem ? { connectionProblem: problem, connectionProblemAt: s.connectionProblemAt ?? now } : {}),
        })
        .where(eq(taxSellers.id, s.id)),
    );
    if (s.kind !== 'practice' && (problem || tries === TELL_AFTER)) {
      await this.alerts.notify({
        kind: 'tax.provider',
        key: `tax.provider:${s.id}`,
        title: problem ? 'The tax provider refuses a key' : 'The tax provider does not answer',
        body: `Tax invoices of ${s.kind === 'netport' ? 'NetPort itself' : 'one ISP'} wait and are sent later. Payments and internet are not touched. First step: open Tax & eTIMS in the platform.`,
        severity: 'warning',
        tenantId: s.tenantId ?? undefined,
        ends: 'resolve',
      });
    }
  }

  private async working(s: Seller) {
    const told = s.failedTries >= TELL_AFTER || !!s.connectionProblem;
    s.failedTries = 0;
    s.connectionProblem = null;
    s.restUntil = null;
    await this.db.asSystem((tx) => tx.update(taxSellers).set({ failedTries: 0, restUntil: null, connectionProblem: null, connectionProblemAt: null }).where(eq(taxSellers.id, s.id)));
    if (told && s.kind !== 'practice') await this.alerts.resolve(`tax.provider:${s.id}`);
  }

  /** The provider says a document changed. Its message is only a hint: the answer is asked for by us. */
  async hint(callbackToken: string, number: string): Promise<void> {
    await this.db.asSystem(async (tx) => {
      const [s] = await tx.select({ id: taxSellers.id }).from(taxSellers).where(eq(taxSellers.callbackToken, callbackToken));
      if (s) await tx.update(taxDocuments).set({ nextTryAt: new Date() }).where(and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.number, number), eq(taxDocuments.status, 'sent')));
    });
  }
}
