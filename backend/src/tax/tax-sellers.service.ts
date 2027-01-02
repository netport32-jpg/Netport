import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { encryptSecret, last4, randomToken } from '../common/crypto';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors';
import { csvRow } from '../common/csv';
import { offsetOf, paged } from '../common/pagination';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, plans, taxDayChecks, taxDocuments, taxLines, taxSellers, tenantSettings, tenants, type TaxCode, type TaxDocStatus, type TaxMode, type TaxStep } from '../database/schema';
import { NETPORT_LINES, TaxPlanner, type Seller, type TaxDoc } from './tax-planner.service';
import { TaxAccess } from './tax-access.service';
import { TaxDocumentRefused, TaxKeyRefused, TaxProvider, TaxProviderDown } from './tax-provider';
import { TaxSender } from './tax-sender.service';
import { addDays, CLASS_CODES, cleanPin, kenyaDay, kenyaMidnight, KRA_PIN, TAX_STEPS } from './tax-rules';

export interface SellerDetails {
  kraPin?: string;
  registeredName?: string;
  address?: string;
  branch?: string | null;
  vatRegistered?: boolean;
  chargesExcise?: boolean;
  hotspotSales?: 'each' | 'leave_out';
}
export interface CheckItem {
  key: 'details' | 'excise' | 'hotspot' | 'codes' | TaxStep | 'connected' | 'test' | 'live';
  done: boolean;
}
export interface LineDto {
  key: string;
  name: string;
  kind: string | null;
  active: boolean;
  taxCode: TaxCode | null;
  classCode: string;
  confirmedBy: string | null;
}
export type DocFilter = 'all' | 'to_fix' | 'waiting' | 'accepted' | 'by_hand';
export interface DocQuery {
  page: number;
  limit: number;
  show: DocFilter;
  environment: 'live' | 'test';
  search?: string;
}

const FILTERS: Record<DocFilter, TaxDocStatus[] | null> = {
  all: null,
  to_fix: ['needs_details', 'refused'],
  waiting: ['waiting', 'sent'],
  accepted: ['accepted'],
  by_hand: ['by_hand'],
};

export const toDocDto = (d: TaxDoc) => ({
  id: d.id,
  number: d.number,
  kind: d.kind,
  environment: d.environment,
  status: d.status,
  problem: d.problem,
  soldAt: d.soldAt.toISOString(),
  description: d.description,
  price: d.priceCents / 100,
  discount: d.discountCents / 100,
  amount: d.amountCents / 100,
  tax: d.taxCents === null ? null : d.taxCents / 100,
  taxCode: d.taxCode,
  classCode: d.classCode,
  payCode: d.payCode,
  buyerName: d.buyerName,
  buyerPin: d.buyerPin,
  sellerName: d.sellerName,
  sellerPin: d.sellerPin,
  sellerAddress: d.sellerAddress,
  customerId: d.customerId,
  originalId: d.originalId,
  reason: d.reason,
  tries: d.tries,
  byHand: d.byHand,
  kraNumber: d.kraNumber,
  kraSerial: d.kraSerial,
  kraSignature: d.kraSignature,
  kraInternal: d.kraInternal,
  kraUrl: d.kraUrl,
  acceptedAt: d.acceptedAt?.toISOString() ?? null,
  amountDiffers: d.amountDiffers,
});
export type TaxDocDto = ReturnType<typeof toDocDto>;

/** Setting up one seller and looking at its documents: an ISP, or NetPort itself (no ISP id). */
@Injectable()
export class TaxSellers {
  constructor(
    private readonly db: DatabaseService,
    private readonly planner: TaxPlanner,
    private readonly sender: TaxSender,
    private readonly provider: TaxProvider,
    private readonly access: TaxAccess,
  ) {}

  /** The seller's row, made on first use with what the ISP already told us under Finance. */
  async of(tenantId: string | null): Promise<Seller> {
    return this.planner.scope({ tenantId }, async (tx) => {
      const mine = tenantId ? eq(taxSellers.tenantId, tenantId) : and(isNull(taxSellers.tenantId), eq(taxSellers.kind, 'netport'));
      const [have] = await tx.select().from(taxSellers).where(mine);
      if (have) return have;
      const [known] = tenantId
        ? await tx.select({ name: tenants.name, pin: tenantSettings.kraPin, vat: tenantSettings.vatEnabled }).from(tenants).leftJoin(tenantSettings, eq(tenantSettings.tenantId, tenants.id)).where(eq(tenants.id, tenantId))
        : [];
      const pin = known?.pin ? cleanPin(known.pin) : null;
      await tx
        .insert(taxSellers)
        .values({
          tenantId,
          kind: tenantId ? 'isp' : 'netport',
          kraPin: pin && KRA_PIN.test(pin) ? pin : null,
          vatRegistered: known?.vat || null,
          // Different for each seller, so a number never meets one from the seller's other systems.
          numberPrefix: `NP${randomToken(8).replace(/[^a-z0-9]/gi, '').slice(0, 4).toUpperCase()}`,
        })
        .onConflictDoNothing();
      const [made] = await tx.select().from(taxSellers).where(mine);
      return made;
    });
  }

  async lines(s: Seller): Promise<LineDto[]> {
    return this.planner.scope(s, (tx) => this.linesIn(tx, s));
  }

  private async linesIn(tx: Tx, s: Seller): Promise<LineDto[]> {
    const saved = new Map((await tx.select().from(taxLines).where(eq(taxLines.sellerId, s.id))).map((l) => [l.lineKey, l]));
    const base: { key: string; name: string; kind: string | null; active: boolean }[] =
      s.kind === 'isp'
        ? [
            ...(await tx.select().from(plans).where(and(eq(plans.tenantId, s.tenantId!), isNull(plans.deletedAt))).orderBy(desc(plans.isActive), asc(plans.sortOrder), asc(plans.name))).map((p) => ({ key: `plan:${p.id}`, name: p.name, kind: p.kind, active: p.isActive })),
            { key: 'other', name: 'Payments without a package', kind: null, active: true },
          ]
        : (Object.keys(NETPORT_LINES) as (keyof typeof NETPORT_LINES)[]).map((k) => ({ key: `netport:${k}`, name: NETPORT_LINES[k], kind: null, active: true }));
    return base.map((b) => {
      const tax = TaxPlanner.taxFor(s, saved, b.key);
      return {
        ...b,
        taxCode: tax?.taxCode ?? null,
        classCode: saved.get(b.key)?.classCode ?? (b.key === 'netport:messages' ? CLASS_CODES.messages : b.key.startsWith('netport:') ? CLASS_CODES.software : CLASS_CODES.internet),
        confirmedBy: saved.get(b.key)?.confirmedBy ?? null,
      };
    });
  }

  /** What is done and what is not, in the order of the setup. */
  async checklist(s: Seller): Promise<CheckItem[]> {
    return this.planner.scope(s, async (tx) => {
      const lines = await this.linesIn(tx, s);
      const hotspot = lines.some((l) => l.kind === 'hotspot');
      const [tested] = await tx.select({ id: taxDocuments.id }).from(taxDocuments).where(and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.environment, 'test'), eq(taxDocuments.status, 'accepted'))).limit(1);
      const items: CheckItem[] = [
        { key: 'details', done: !!(s.kraPin && s.registeredName && s.address && s.vatRegistered !== null) },
        { key: 'excise', done: s.chargesExcise === false || (s.chargesExcise === true && s.exciseCleared) },
        ...(hotspot ? [{ key: 'hotspot' as const, done: s.hotspotSales !== null }] : []),
        { key: 'codes', done: lines.filter((l) => l.active && (l.kind !== 'hotspot' || s.hotspotSales !== 'leave_out')).every((l) => l.taxCode) },
        { key: 'accountant', done: !!s.steps.accountant },
        { key: 'agreement', done: !!s.steps.agreement },
        { key: 'kra_signup', done: !!s.steps.kra_signup },
        { key: 'connected', done: !!s.apiKeyEnc },
        { key: 'test', done: !!tested },
        { key: 'live', done: s.environment === 'live' },
      ];
      return items;
    });
  }

  async overview(tenantId: string | null) {
    const s = await this.of(tenantId);
    const g = await this.access.stage();
    const checklist = await this.checklist(s);
    const counts = await this.planner.scope(s, async (tx) => {
      const rows = await tx
        .select({ status: taxDocuments.status, n: count(), oldest: sql<string | null>`min(${taxDocuments.soldAt})` })
        .from(taxDocuments)
        .where(and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.environment, 'live')))
        .groupBy(taxDocuments.status);
      return rows;
    });
    const n = (...st: TaxDocStatus[]) => counts.filter((c) => st.includes(c.status)).reduce((a, c) => a + c.n, 0);
    const waiting = n('waiting', 'sent');
    return {
      mode: s.mode,
      startDate: s.startDate,
      details: {
        kraPin: s.kraPin,
        registeredName: s.registeredName,
        address: s.address,
        branch: s.branch,
        vatRegistered: s.vatRegistered,
        chargesExcise: s.chargesExcise,
        exciseCleared: s.exciseCleared,
        hotspotSales: s.hotspotSales,
      },
      steps: s.steps,
      connection: {
        provider: this.provider.name,
        environment: s.environment,
        keyEnding: s.apiKeyLast4,
        connectedAt: s.connectedAt?.toISOString() ?? null,
        businessName: s.connectedName,
        problem: s.connectionProblem,
      },
      checklist,
      canStart: { automatic: checklist.every((c) => c.done), by_hand: checklist.filter((c) => ['details', 'hotspot', 'codes', 'accountant'].includes(c.key)).every((c) => c.done) },
      counts: { toFix: n('needs_details', 'refused'), waiting, accepted: n('accepted'), byHand: n('by_hand') },
      /** Why nothing goes out although documents wait. */
      holdUp: !waiting ? null : g.paused ? ('paused' as const) : s.mode === 'automatic' && !s.firstApprovedAt ? ('first_check' as const) : s.restUntil && s.restUntil > new Date() ? ('provider' as const) : null,
      everReal: !!s.firstLiveAt,
    };
  }

  private async update(s: Seller, values: Partial<typeof taxSellers.$inferInsert>): Promise<Seller> {
    const [row] = await this.planner.scope(s, (tx) => tx.update(taxSellers).set(values).where(eq(taxSellers.id, s.id)).returning());
    return row;
  }

  async saveDetails(tenantId: string | null, d: SellerDetails) {
    const s = await this.of(tenantId);
    if (d.kraPin !== undefined && d.kraPin !== s.kraPin) {
      if (s.mode !== 'off') throw conflict('TAX_RUNNING', 'Switch tax invoices off before changing the KRA PIN. Then connect the new business and switch on again.');
      // Another business: the old key must not send for it.
      if (s.apiKeyEnc) await this.update(s, { apiKeyEnc: null, apiKeyLast4: null, environment: null, connectedAt: null, connectedName: null });
    }
    if (s.mode === 'automatic' && d.chargesExcise && !s.exciseCleared) throw conflict('TAX_EXCISE', 'Excise duty needs a check by NetPort first. Switch tax invoices off, then ask NetPort.');
    const next = await this.update(s, d);
    await this.planner.recode(next);
    return this.overview(tenantId);
  }

  async saveStep(tenantId: string | null, step: TaxStep, done: boolean, by: string) {
    if (!TAX_STEPS.includes(step)) throw badRequest('UNKNOWN_STEP', 'Unknown step');
    const s = await this.of(tenantId);
    const steps = { ...s.steps };
    if (done) steps[step] = `${by}, ${kenyaDay(new Date())}`;
    else delete steps[step];
    await this.update(s, { steps });
    return this.overview(tenantId);
  }

  async saveLines(tenantId: string | null, input: { key: string; taxCode: TaxCode; classCode: string }[], by: string): Promise<LineDto[]> {
    const s = await this.of(tenantId);
    if (s.vatRegistered === false && input.some((l) => l.taxCode !== 'D')) throw unprocessable('TAX_NOT_REGISTERED', 'A business that is not registered for VAT uses code D for everything.');
    await this.planner.scope(s, async (tx) => {
      const known = new Set((await this.linesIn(tx, s)).map((l) => l.key));
      const wrong = input.find((l) => !known.has(l.key));
      if (wrong) throw notFound('Package', 'PACKAGE_NOT_FOUND');
      for (const l of input) {
        const row = { taxCode: l.taxCode, classCode: l.classCode, confirmedBy: by, confirmedAt: new Date() };
        await tx.insert(taxLines).values({ sellerId: s.id, tenantId: s.tenantId, lineKey: l.key, ...row }).onConflictDoUpdate({ target: [taxLines.sellerId, taxLines.lineKey], set: row });
      }
    });
    await this.planner.recode(s);
    return this.lines(s);
  }

  /** Checks the key with the provider before keeping it, and that it is the same business. */
  async connect(tenantId: string | null, environment: 'test' | 'live', apiKey: string) {
    const s = await this.of(tenantId);
    if (!s.kraPin) throw unprocessable('TAX_DETAILS_FIRST', 'Fill in the business details first, so that we can check the key belongs to you.');
    if (environment === 'test' && s.mode === 'automatic') throw conflict('TAX_RUNNING', 'Real tax invoices are on. Switch them off before connecting a test key.');
    let business: { pin: string; name: string };
    try {
      business = await this.provider.check({ environment, key: apiKey });
    } catch (err) {
      if (err instanceof TaxKeyRefused) throw unprocessable('TAX_KEY_REFUSED', `${this.provider.name} does not accept this key. Copy it again from your account there.`);
      if (err instanceof TaxProviderDown || err instanceof TaxDocumentRefused) throw unprocessable('TAX_PROVIDER_DOWN', `${this.provider.name} did not answer properly. Nothing was saved. Try again in a few minutes.`);
      throw err;
    }
    // Test accounts carry a made-up PIN, so only a real one must match.
    if (environment === 'live' && business.pin !== s.kraPin) throw unprocessable('TAX_OTHER_BUSINESS', 'This key belongs to another KRA PIN than the one in your details. Nothing was saved.');
    await this.update(s, {
      environment,
      apiKeyEnc: encryptSecret(apiKey, s.tenantId),
      apiKeyLast4: last4(apiKey),
      connectedAt: new Date(),
      connectedName: business.name.slice(0, 200),
      connectionProblem: null,
      connectionProblemAt: null,
      restUntil: null,
      failedTries: 0,
    });
    return this.overview(tenantId);
  }

  async disconnect(tenantId: string | null) {
    const s = await this.of(tenantId);
    if (s.mode === 'automatic') throw conflict('TAX_RUNNING', 'Switch tax invoices off first.');
    await this.update(s, { environment: null, apiKeyEnc: null, apiKeyLast4: null, connectedAt: null, connectedName: null, connectionProblem: null, connectionProblemAt: null });
    return this.overview(tenantId);
  }

  async setMode(tenantId: string | null, mode: TaxMode, startDate?: string) {
    const s = await this.of(tenantId);
    if (mode !== 'off') {
      const list = await this.checklist(s);
      const needed: CheckItem['key'][] = mode === 'automatic' ? list.map((c) => c.key) : ['details', 'hotspot', 'codes', 'accountant'];
      const missing = list.filter((c) => !c.done && needed.includes(c.key)).map((c) => c.key);
      if (missing.length) throw unprocessable('TAX_NOT_READY', 'Finish the steps that are still open first.', { missing });
    }
    const today = kenyaDay(new Date());
    const start = startDate ?? s.startDate ?? today;
    if (mode !== 'off' && (start > today || start < addDays(today, -365))) throw badRequest('TAX_START_DATE', 'Choose today or a day in the last 12 months.');
    const next = await this.update(s, { mode, ...(mode !== 'off' ? { startDate: start } : {}) });
    await this.planner.scope(next, async (tx) => {
      const live = and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.environment, 'live'));
      // What was handed over already stays with the provider; the rest follows the new way of working.
      if (mode === 'by_hand') {
        await tx.update(taxDocuments).set({ byHand: true, status: 'by_hand' }).where(and(live, eq(taxDocuments.status, 'waiting'), eq(taxDocuments.unsure, false), sql`(${taxDocuments.originalId} is null or exists (select 1 from tax_documents o where o.id = ${taxDocuments.originalId} and o.provider_id is null))`));
      } else if (mode === 'automatic') {
        await tx.update(taxDocuments).set({ byHand: false, status: 'waiting', nextTryAt: new Date() }).where(and(live, eq(taxDocuments.status, 'by_hand'), sql`(${taxDocuments.originalId} is null or exists (select 1 from tax_documents o where o.id = ${taxDocuments.originalId} and not (o.status = 'accepted' and o.by_hand)))`));
      }
    });
    // The whole time since the start day, so that earlier payments the seller asked for are there at once.
    await this.planner.plan(next, { all: true });
    return this.overview(tenantId);
  }

  /** One small invoice in KRA's test system. It is not a tax document. */
  async sendTest(tenantId: string | null): Promise<TaxDocDto> {
    const s = await this.of(tenantId);
    if (s.environment !== 'test' || !s.apiKeyEnc) throw unprocessable('TAX_TEST_KEY', 'Connect your test key first.');
    if (s.vatRegistered === null) throw unprocessable('TAX_DETAILS_FIRST', 'Fill in the business details first.');
    const sourceKey = `test:${randomUUID()}`;
    await this.planner.add(s, 'test', [{ sourceKey, kind: 'invoice', soldAt: new Date(), lineKey: s.kind === 'isp' ? 'other' : 'netport:software', description: 'Test invoice from NetPort', amountCents: 1000, payCode: '06' }]);
    await this.planner.scope(s, (tx) =>
      tx.update(taxDocuments).set({ taxCode: s.vatRegistered ? 'B' : 'D', classCode: CLASS_CODES.internet, taxCents: s.vatRegistered ? 138 : 0, status: 'waiting', problem: null }).where(and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.sourceKey, sourceKey), eq(taxDocuments.status, 'needs_details'))),
    );
    await this.sender.deliver(s.id);
    const [d] = await this.planner.scope(s, (tx) => tx.select().from(taxDocuments).where(and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.sourceKey, sourceKey))));
    return toDocDto(d);
  }

  async documents(tenantId: string | null, q: DocQuery) {
    const s = await this.of(tenantId);
    const statuses = FILTERS[q.show];
    const like = q.search ? `%${q.search.replace(/[\\%_]/g, '\\$&')}%` : null;
    const where = and(
      eq(taxDocuments.sellerId, s.id),
      eq(taxDocuments.environment, q.environment),
      statuses ? inArray(taxDocuments.status, statuses) : undefined,
      like ? or(ilike(taxDocuments.number, like), ilike(taxDocuments.buyerName, like), ilike(taxDocuments.kraNumber, like), ilike(taxDocuments.buyerPin, like)) : undefined,
    );
    return this.planner.scope(s, async (tx) => {
      const [{ n }] = await tx.select({ n: count() }).from(taxDocuments).where(where);
      const rows = await tx.select().from(taxDocuments).where(where).orderBy(desc(taxDocuments.soldAt), desc(taxDocuments.number)).limit(q.limit).offset(offsetOf(q));
      return paged(rows.map(toDocDto), n, q);
    });
  }

  private async doc(s: Seller, id: string): Promise<TaxDoc> {
    const [d] = await this.planner.scope(s, (tx) => tx.select().from(taxDocuments).where(and(eq(taxDocuments.id, id), eq(taxDocuments.sellerId, s.id))));
    if (!d) throw notFound('Tax invoice', 'TAX_DOCUMENT_NOT_FOUND');
    return d;
  }

  async document(tenantId: string | null, id: string) {
    const s = await this.of(tenantId);
    const d = await this.doc(s, id);
    const original = d.originalId ? await this.doc(s, d.originalId) : null;
    return { ...toDocDto(d), original: original ? { number: original.number, kraNumber: original.kraNumber } : null };
  }

  /** Sends a refused one again, under the same number, with the details as they are now. */
  async retry(tenantId: string | null, id: string, buyerPin?: string | null): Promise<TaxDocDto> {
    const s = await this.of(tenantId);
    const d = await this.doc(s, id);
    if (d.status !== 'refused') throw conflict('TAX_NOT_REFUSED', 'Only a refused one can be sent again.');
    const [row] = await this.planner.scope(s, async (tx) => {
      if (buyerPin !== undefined && d.customerId) await tx.update(customers).set({ kraPin: buyerPin }).where(eq(customers.id, d.customerId));
      return tx
        .update(taxDocuments)
        .set({
          status: d.byHand ? 'by_hand' : 'waiting',
          problem: null,
          nextTryAt: new Date(),
          sellerName: s.registeredName,
          sellerPin: s.kraPin,
          sellerAddress: [s.address, s.branch].filter(Boolean).join(', ') || null,
          ...(buyerPin !== undefined ? { buyerPin } : {}),
        })
        .where(and(eq(taxDocuments.id, id), eq(taxDocuments.status, 'refused')))
        .returning();
    });
    if (!row) throw conflict('TAX_NOT_REFUSED', 'Only a refused one can be sent again.');
    return toDocDto(row);
  }

  /** The seller typed it in at KRA and notes the number here. A typing mistake can be put right. */
  async enterByHand(tenantId: string | null, id: string, b: { kraNumber: string; issuedAt: Date }): Promise<TaxDocDto> {
    const s = await this.of(tenantId);
    const d = await this.doc(s, id);
    if (!d.byHand || !['by_hand', 'accepted'].includes(d.status)) throw conflict('TAX_NOT_BY_HAND', 'NetPort sends this one to KRA itself.');
    const row = await this.planner.scope(s, async (tx) => {
      const [same] = await tx.select({ number: taxDocuments.number }).from(taxDocuments).where(and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.kraNumber, b.kraNumber), sql`${taxDocuments.id} <> ${id}`)).limit(1);
      if (same) throw conflict('TAX_NUMBER_USED', `This KRA number is already written at ${same.number}.`);
      const [r] = await tx.update(taxDocuments).set({ status: 'accepted', kraNumber: b.kraNumber, acceptedAt: b.issuedAt, problem: null }).where(eq(taxDocuments.id, id)).returning();
      await tx.update(taxSellers).set({ firstLiveAt: new Date() }).where(and(eq(taxSellers.id, s.id), isNull(taxSellers.firstLiveAt)));
      return r;
    });
    return toDocDto(row);
  }

  /** Everything in a period, for the accountant. */
  async csv(tenantId: string | null, from: string, to: string): Promise<string> {
    if (from > to || addDays(from, 366) < to) throw badRequest('TAX_PERIOD', 'Choose a period of up to one year.');
    const s = await this.of(tenantId);
    const rows = await this.planner.scope(s, (tx) =>
      tx
        .select({ d: taxDocuments, original: sql<string | null>`(select o.kra_number from tax_documents o where o.id = ${taxDocuments.originalId})` })
        .from(taxDocuments)
        .where(and(eq(taxDocuments.sellerId, s.id), eq(taxDocuments.environment, 'live'), gte(taxDocuments.soldAt, kenyaMidnight(from)), lt(taxDocuments.soldAt, kenyaMidnight(addDays(to, 1)))))
        .orderBy(asc(taxDocuments.soldAt), asc(taxDocuments.number)),
    );
    const head = ['Date', 'NetPort number', 'Type', 'Customer', 'Customer KRA PIN', 'Description', 'Tax code', 'Amount without tax', 'Tax', 'Amount with tax', 'State', 'KRA number', 'KRA serial', 'Corrects KRA number', 'KRA link'];
    const money = (c: number | null, sign: number) => (c === null ? '' : ((sign * c) / 100).toFixed(2));
    return [
      csvRow(head),
      ...rows.map(({ d, original }) => {
        const sign = d.kind === 'credit_note' ? -1 : 1;
        // Money is text that starts with a minus in a credit note; it is a number of ours, so the formula guard is not for it.
        const m = (c: number | null) => `"${money(c, sign)}"`;
        return [
          csvRow([kenyaDay(d.soldAt), d.number, d.kind === 'invoice' ? 'Invoice' : 'Credit note', d.buyerName, d.buyerPin, d.description, d.taxCode]),
          m(d.taxCents === null ? null : d.amountCents - d.taxCents),
          m(d.taxCents),
          m(d.amountCents),
          csvRow([d.status.replace('_', ' '), d.kraNumber, d.kraSerial, original, d.kraUrl]),
        ].join(',');
      }),
    ].join('\r\n');
  }

  async days(tenantId: string | null) {
    const s = await this.of(tenantId);
    const rows = await this.planner.scope(s, (tx) => tx.select().from(taxDayChecks).where(eq(taxDayChecks.sellerId, s.id)).orderBy(desc(taxDayChecks.day)).limit(35));
    return rows.map((r) => ({
      day: r.day,
      payments: r.payments,
      invoices: r.invoices,
      creditNotes: r.creditNotes,
      paid: r.paidCents / 100,
      invoiced: r.invoicedCents / 100,
      credited: r.creditedCents / 100,
      withProvider: r.withProvider,
      differences: r.differences,
    }));
  }

  // ---------------- The customer ----------------

  async customerView(tenantId: string, customerId: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [c] = await tx.select({ pin: customers.kraPin }).from(customers).where(eq(customers.id, customerId));
      const [s] = await tx.select({ mode: taxSellers.mode, live: taxSellers.firstLiveAt }).from(taxSellers).where(eq(taxSellers.tenantId, tenantId));
      // Until the ISP really issues them, a customer hears nothing.
      if (!s || (s.mode === 'off' && !s.live)) return { available: false, kraPin: null, invoices: [] };
      const rows = await tx
        .select()
        .from(taxDocuments)
        .where(and(eq(taxDocuments.customerId, customerId), eq(taxDocuments.environment, 'live'), eq(taxDocuments.status, 'accepted')))
        .orderBy(desc(taxDocuments.soldAt))
        .limit(100);
      return { available: true, kraPin: c?.pin ?? null, invoices: rows.map(toCustomerDoc) };
    });
  }

  async saveCustomerPin(tenantId: string, customerId: string, pin: string | null) {
    const [row] = await this.db.withTenant(tenantId, (tx) => tx.update(customers).set({ kraPin: pin }).where(and(eq(customers.id, customerId), isNull(customers.deletedAt))).returning({ pin: customers.kraPin }));
    if (!row) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    return { kraPin: row.pin };
  }

  /** What NetPort issued to this ISP. Shown once NetPort offers tax invoices to ISPs at all. */
  async fromNetport(tenantId: string) {
    const g = await this.access.stage();
    if (g.stage !== 'chosen' && g.stage !== 'all') return [];
    const mine: SQL = and(eq(taxDocuments.buyerTenantId, tenantId), eq(taxDocuments.environment, 'live'), eq(taxDocuments.status, 'accepted'))!;
    const rows = await this.db.asSystem((tx) => tx.select().from(taxDocuments).where(mine).orderBy(desc(taxDocuments.soldAt)).limit(100));
    return rows.map(toCustomerDoc);
  }
}

/** What a buyer may see: the document itself, nothing of how it was sent. */
function toCustomerDoc(d: TaxDoc) {
  const { problem: _p, tries: _t, customerId: _c, amountDiffers: _a, environment: _e, ...rest } = toDocDto(d);
  return rest;
}
