import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { badRequest, conflict } from '../../common/errors';
import { DatabaseService } from '../../database/database.service';
import { missedPaymentChecks, mpesaCallbacks, payments, tenantCollectionAccounts } from '../../database/schema';
import { TenantSettingsService, asDarajaAccount, callbackUrlsFor, type DarajaAccountRow } from '../../tenancy/tenant-settings.service';
import { isVouched } from '../payment-ledger.service';
import { MpesaCallbacksService } from './callbacks.service';
import { CredentialsUnavailableError, DarajaCredentialResolver } from './credentials';
import { DarajaClient, DarajaError, darajaTimestamp, type PulledTransaction } from './daraja.client';

type CheckRow = typeof missedPaymentChecks.$inferSelect;

const MINUTE = 60_000;
const EVERY_MS = 15 * MINUTE;
/** M-Pesa answers for 48 hours; a little less, so that the request is not refused on its way. */
const REACH_MS = 48 * 60 * MINUTE - 10 * MINUTE;
/**
 * Every question goes this far back into time already covered: payments can be listed late, and the
 * documentation does not say whether the times are Kenyan or UTC. Known codes are skipped.
 */
const OVERLAP_MS = 3.5 * 60 * MINUTE;
const PAGE = 100;
const MAX_CALLS = 150;
const PARALLEL = 5;

/** What went wrong, for the person who runs the ISP. */
function plainError(err: unknown): string {
  if (err instanceof CredentialsUnavailableError) return 'Add the Daraja consumer key and secret of this Paybill or Till first.';
  if (!(err instanceof DarajaError)) return 'NetPort could not finish the check. It tries again by itself.';
  const code = `${err.code ?? ''} ${err.status ?? ''}`;
  if (/401|404\.001\.03/.test(code)) return 'M-Pesa did not accept the consumer key and secret. Please check them above.';
  if (/403|404/.test(code)) return 'Safaricom has not switched this on for your app yet. Ask apisupport@safaricom.co.ke to approve "Pull Transactions" for this Paybill or Till.';
  if (/400\.001|400\.002/.test(code)) return `M-Pesa refused the request: ${err.message}. Check the number of this Paybill or Till, and that Safaricom has approved "Pull Transactions" for it.`;
  if (!err.status && !err.code) return 'M-Pesa could not be reached. NetPort tries again by itself.';
  return `M-Pesa answered: ${err.message}`.slice(0, 300);
}

/** The documentation shows `2020-08-05T10:13:00Z`; the same without the Z, or Daraja's 14 digits, are read too. */
export function pulledTime(raw: string, now = new Date()): Date | null {
  const digits = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(raw);
  const local = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d)?$/.test(raw);
  const at = new Date(digits ? `${digits[1]}-${digits[2]}-${digits[3]}T${digits[4]}:${digits[5]}:${digits[6]}+03:00` : local ? `${raw.replace(' ', 'T')}+03:00` : raw);
  if (Number.isNaN(at.getTime())) return null;
  // Kenyan time marked as UTC lies up to three hours ahead.
  return at.getTime() > now.getTime() + 2 * MINUTE ? new Date(at.getTime() - 180 * MINUTE) : at;
}

/**
 * Asks M-Pesa which payments it received, and hands the ones NetPort never heard about to the same
 * code that handles M-Pesa's own messages. Off until an ISP turns it on: Safaricom must approve it
 * per Paybill or Till. NOT VERIFIED against real M-Pesa.
 */
@Injectable()
export class MissedPaymentsService {
  private readonly logger = new Logger(MissedPaymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly client: DarajaClient,
    private readonly creds: DarajaCredentialResolver,
    private readonly settings: TenantSettingsService,
    private readonly callbacks: MpesaCallbacksService,
  ) {}

  async list() {
    const rows = await this.db.tx((tx) =>
      tx
        .select({ a: tenantCollectionAccounts, c: missedPaymentChecks })
        .from(tenantCollectionAccounts)
        .leftJoin(missedPaymentChecks, eq(missedPaymentChecks.accountId, tenantCollectionAccounts.id))
        .where(inArray(tenantCollectionAccounts.type, ['paybill', 'till']))
        .orderBy(asc(tenantCollectionAccounts.createdAt)),
    );
    return { data: rows.map(({ a, c }) => toDto(a, c)) };
  }

  async set(tenantId: string, accountId: string, b: { enabled: boolean; nominatedNumber?: string }) {
    const account = asDarajaAccount(await this.settings.getCollectionRow(tenantId, accountId));
    const save = (v: Partial<CheckRow>) =>
      this.db.withTenant(tenantId, async (tx) => {
        const [r] = await tx
          .insert(missedPaymentChecks)
          .values({ tenantId, accountId, ...v })
          .onConflictDoUpdate({ target: missedPaymentChecks.accountId, set: { updatedAt: new Date(), ...v } })
          .returning();
        return r;
      });
    if (!b.enabled) return toDto(account, await save({ enabled: false, lastError: null }));
    const [before] = await this.db.withTenant(tenantId, (tx) => tx.select().from(missedPaymentChecks).where(eq(missedPaymentChecks.accountId, accountId)));
    const nominatedNumber = b.nominatedNumber ?? before?.nominatedNumber;
    if (!nominatedNumber) throw badRequest('NOMINATED_NUMBER_REQUIRED', 'Enter the phone number Safaricom has on record for this Paybill or Till.');
    if (!before?.registeredAt || nominatedNumber !== before.nominatedNumber) {
      try {
        await this.client.registerPull(this.creds.resolve(account), { shortcode: account.shortcode, nominatedNumber, callbackUrl: callbackUrlsFor(account.webhookToken).c2bConfirmation });
      } catch (err) {
        const message = plainError(err);
        await save({ enabled: false, nominatedNumber, registeredAt: null, lastError: message });
        throw badRequest('MISSED_PAYMENTS_NOT_ON', message);
      }
    }
    // The time it was switched off on purpose is not a gap.
    const fresh = before?.enabled ? {} : { coveredUntil: null, lastCheckedAt: null };
    return toDto(account, await save({ enabled: true, nominatedNumber, registeredAt: before?.registeredAt ?? new Date(), lastError: null, ...fresh }));
  }

  async checkNow(tenantId: string, accountId: string) {
    const account = asDarajaAccount(await this.settings.getCollectionRow(tenantId, accountId));
    const claimed = await this.claim(tenantId, accountId, MINUTE);
    if (!claimed) throw conflict('CHECKED_JUST_NOW', 'It is switched off, or M-Pesa was asked less than a minute ago.');
    return toDto(account, await this.check(account, claimed));
  }

  /** Called by the payment sweep every few minutes; each account is asked every 15. */
  async checkDue(): Promise<{ checked: number }> {
    const due = await this.db.asSystem((tx) =>
      tx
        .select({ a: tenantCollectionAccounts })
        .from(missedPaymentChecks)
        .innerJoin(tenantCollectionAccounts, eq(tenantCollectionAccounts.id, missedPaymentChecks.accountId))
        .where(and(eq(missedPaymentChecks.enabled, true), eq(tenantCollectionAccounts.isActive, true), or(isNull(missedPaymentChecks.lastCheckedAt), lt(missedPaymentChecks.lastCheckedAt, new Date(Date.now() - EVERY_MS)))))
        .orderBy(sql`${missedPaymentChecks.lastCheckedAt} asc nulls first`)
        .limit(200),
    );
    let checked = 0;
    for (let i = 0; i < due.length; i += PARALLEL) {
      await Promise.all(
        due.slice(i, i + PARALLEL).map(async ({ a }) => {
          try {
            const row = await this.claim(a.tenantId, a.id, EVERY_MS);
            if (!row) return;
            await this.check(asDarajaAccount(a), row);
            checked++;
          } catch (err) {
            this.logger.error({ err, accountId: a.id }, 'Missed payment check failed');
          }
        }),
      );
    }
    return { checked };
  }

  /** One server asks at a time. */
  private async claim(tenantId: string, accountId: string, minGap: number): Promise<CheckRow | undefined> {
    const now = new Date();
    return this.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx
        .update(missedPaymentChecks)
        .set({ lastCheckedAt: now })
        .where(and(eq(missedPaymentChecks.accountId, accountId), eq(missedPaymentChecks.enabled, true), or(isNull(missedPaymentChecks.lastCheckedAt), lt(missedPaymentChecks.lastCheckedAt, new Date(now.getTime() - minGap)))))
        .returning();
      return r;
    });
  }

  private async check(account: DarajaAccountRow, row: CheckRow): Promise<CheckRow> {
    const now = new Date();
    const oldest = new Date(now.getTime() - REACH_MS);
    const from = row.coveredUntil ? new Date(Math.max(row.coveredUntil.getTime() - OVERLAP_MS, oldest.getTime())) : oldest;
    const result: Partial<CheckRow> = {};
    try {
      const found = await this.ask(account, from, now);
      const recovered = await this.record(account, found, now);
      Object.assign(result, { coveredUntil: now, lastError: null });
      // NetPort or M-Pesa was away for longer than M-Pesa looks back.
      if (row.coveredUntil && row.coveredUntil < oldest) Object.assign(result, { gapFrom: row.gapFrom ?? row.coveredUntil, gapTo: oldest });
      if (recovered) Object.assign(result, { lastRecoveredAt: now, recoveredCount: row.recoveredCount + recovered });
    } catch (err) {
      this.logger.warn({ accountId: account.id, reason: err instanceof Error ? err.message : 'unknown' }, 'M-Pesa did not list payments');
      result.lastError = plainError(err);
    }
    return this.db.withTenant(account.tenantId, async (tx) => (await tx.update(missedPaymentChecks).set(result).where(eq(missedPaymentChecks.accountId, account.id)).returning())[0]);
  }

  /** Every payment between two moments. */
  private async ask(account: DarajaAccountRow, from: Date, to: Date): Promise<PulledTransaction[]> {
    const creds = this.creds.resolve(account);
    const all = new Map<string, PulledTransaction>();
    let calls = 0;
    const read = async (a: Date, b: Date): Promise<void> => {
      let offset = 0;
      for (;;) {
        if (++calls > MAX_CALLS) throw new DarajaError('there are too many payments for one check', 'TOO_MANY');
        const page = await this.client.pullTransactions(creds, { shortcode: account.shortcode, from: a, to: b, offset });
        const fresh = page.filter((t) => !all.has(t.code));
        for (const t of fresh) all.set(t.code, t);
        if (!page.length || (!fresh.length && offset > 0)) break;
        offset += page.length;
      }
      // The documentation does not say what the offset counts. A full first page with nothing behind
      // it may be a cut-off list: shorter times show whether there is more.
      if (offset >= PAGE && offset < PAGE * 2 && b.getTime() - a.getTime() > 2 * MINUTE) {
        const size = all.size;
        const middle = new Date((a.getTime() + b.getTime()) / 2);
        await read(a, middle);
        await read(middle, b);
        if (all.size > size) this.logger.warn({ accountId: account.id }, 'M-Pesa cut a list of payments short');
      }
    };
    await read(from, to);
    return [...all.values()];
  }

  /** Hands over what NetPort does not have. Returns how many were new. */
  private async record(account: DarajaAccountRow, found: PulledTransaction[], now: Date): Promise<number> {
    const incoming = found.filter((t) => !t.type || /c2b|pay ?-?bill|buy ?-?goods|customer/i.test(t.type));
    let recovered = 0;
    for (let i = 0; i < incoming.length; i += 500) {
      const part = incoming.slice(i, i + 500);
      const codes = part.map((t) => t.code);
      const known = await this.db.withTenant(account.tenantId, async (tx) => {
        const paid = await tx.select().from(payments).where(and(eq(payments.provider, 'mpesa'), inArray(payments.providerReceipt, codes)));
        const told = await tx.select({ code: mpesaCallbacks.transId }).from(mpesaCallbacks).where(and(eq(mpesaCallbacks.tenantId, account.tenantId), eq(mpesaCallbacks.kind, 'c2b_confirmation'), inArray(mpesaCallbacks.transId, codes)));
        // A code staff typed and approved still wants M-Pesa's word.
        return new Set([...paid.filter((p) => !isVouched(p)).map((p) => p.providerReceipt), ...told.map((c) => c.code)]);
      });
      for (const t of part) {
        if (known.has(t.code)) continue;
        const at = pulledTime(t.time, now);
        const result = await this.callbacks.handleAsked(account, {
          TransactionType: t.type,
          TransID: t.code,
          TransTime: at ? darajaTimestamp(at) : undefined,
          TransAmount: t.amount,
          BillRefNumber: t.billReference,
          MSISDN: t.phone,
        });
        if (result === 'accepted') recovered++;
      }
    }
    return recovered;
  }
}

function toDto(a: typeof tenantCollectionAccounts.$inferSelect, c: CheckRow | null) {
  return {
    accountId: a.id,
    accountName: a.displayName,
    number: a.tillNumber ?? a.shortcode,
    enabled: c?.enabled ?? false,
    nominatedNumber: c?.nominatedNumber ?? null,
    lastCheckedAt: c?.lastCheckedAt?.toISOString() ?? null,
    coveredUntil: c?.coveredUntil?.toISOString() ?? null,
    lastError: c?.lastError ?? null,
    lastRecoveredAt: c?.lastRecoveredAt?.toISOString() ?? null,
    recoveredCount: c?.recoveredCount ?? 0,
    gapFrom: c?.gapFrom?.toISOString() ?? null,
    gapTo: c?.gapTo?.toISOString() ?? null,
  };
}
