import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { taxDocuments, taxLines, taxSellers, type PaymentProvider, type TaxCode, type TaxDocStatus, type TaxEnvironment } from '../database/schema';
import { notDemo } from '../platform/demo';
import { CLASS_CODES, docNumber, kenyaMidnight, KRA_PIN, payCode, taxInside } from './tax-rules';

export type Seller = typeof taxSellers.$inferSelect;
export type TaxDoc = typeof taxDocuments.$inferSelect;
type Line = typeof taxLines.$inferSelect;

/** One thing that needs a document. `sourceKey` names the money it is about: the same one never gives a second document. */
export interface TaxEvent {
  sourceKey: string;
  kind: 'invoice' | 'credit_note';
  /** Credit notes: the source of the invoice that is corrected. */
  originalKey?: string;
  reason?: string;
  soldAt: Date;
  lineKey: string;
  description: string;
  amountCents: number;
  discountCents?: number;
  payCode: string;
  buyerName?: string | null;
  buyerPin?: string | null;
  paymentId?: string;
  platformPaymentId?: string;
  customerId?: string | null;
  buyerTenantId?: string;
  runId?: string;
}

/** Days back that the quick pass looks at; the nightly one looks at everything since the start day. */
const QUICK_DAYS = 3;
const MAX_AT_ONCE = 500;

export const NETPORT_LINES = { software: 'NetPort software', messages: 'SMS credit', ai: 'Assistant credit' } as const;

const rowsOf = <T>(r: unknown) => (r as { rows: T[] }).rows;
const validPin = (pin: string | null | undefined) => (pin && KRA_PIN.test(pin) ? pin : null);

/**
 * Money of an ISP's customers that needs a tax invoice: credited once, and new to the ISP. Vouchers and
 * account credit were paid for before; a reseller's top-up waits for the accountant to say who sells.
 * `p`: payments, `pl`: the package it is for.
 */
export function needsInvoice(seller: Pick<Seller, 'startDate' | 'hotspotSales'>): SQL {
  return sql`(p.credited_at is not null and p.status in ('success', 'reversed') and p.customer_id is not null and p.reseller_id is null
    and p.provider not in ('credit', 'voucher') and not coalesce(p.raw ? 'duplicateOf', false)
    and coalesce(p.paid_at, p.credited_at) >= ${kenyaMidnight(seller.startDate!)}
    ${seller.hotspotSales === 'each' ? sql`` : sql`and pl.kind is distinct from 'hotspot'`})`;
}
export const PAYMENT_PACKAGE = sql`
  left join invoices i on i.id = p.invoice_id
  left join lateral (select s.plan_id from subscriptions s where s.customer_id = p.customer_id order by s.updated_at desc limit 1) su on i.plan_id is null
  left join plans pl on pl.id = coalesce(i.plan_id, su.plan_id)`;
/** Exactly what arrived, in cents. */
export const PAID_CENTS = sql`coalesce(p.amount_received_cents, coalesce(p.amount_received, p.amount)::bigint * 100)`;

/**
 * Works out which tax documents should exist from what is already recorded, and adds those that are
 * missing. The payment itself never waits for this and does not know about it: a fault here can
 * delay an invoice, never a customer's internet.
 */
@Injectable()
export class TaxPlanner {
  constructor(private readonly db: DatabaseService) {}

  /** An ISP's row in its own scope, NetPort's own rows as the system. */
  scope<T>(s: Pick<Seller, 'tenantId'>, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return s.tenantId ? this.db.withTenant(s.tenantId, fn) : this.db.asSystem(fn);
  }

  async plan(seller: Seller, opts: { all?: boolean } = {}): Promise<number> {
    if (!seller.startDate || seller.mode === 'off') return 0;
    let made = 0;
    for (;;) {
      const events = seller.kind === 'isp' ? await this.ispInvoices(seller, !!opts.all) : await this.netportInvoices(seller);
      made += await this.add(seller, 'live', events);
      if (events.length < MAX_AT_ONCE) break;
    }
    if (seller.kind === 'isp') made += await this.ispCorrections(seller);
    return made;
  }

  private ispInvoices(seller: Seller, all: boolean): Promise<TaxEvent[]> {
    return this.scope(seller, async (tx) => {
      const r = rowsOf<{ id: string; customer_id: string; at: string; cents: string; provider: PaymentProvider; plan_id: string | null; plan: string | null; invoice_cents: string | null; discount: number | null; name: string; pin: string | null }>(
        await tx.execute(sql`
          select p.id, p.customer_id, coalesce(p.paid_at, p.credited_at) as at, ${PAID_CENTS}::bigint as cents, p.provider,
            pl.id as plan_id, pl.name as plan, i.amount::bigint * 100 as invoice_cents, i.discount, c.full_name as name, c.kra_pin as pin
          from payments p join customers c on c.id = p.customer_id ${PAYMENT_PACKAGE}
          where p.tenant_id = ${seller.tenantId} and ${needsInvoice(seller)}
            ${all ? sql`` : sql`and p.credited_at > now() - make_interval(days => ${QUICK_DAYS})`}
            and not exists (select 1 from tax_documents d where d.seller_id = ${seller.id} and d.source_key = 'payment:' || p.id)
          order by p.credited_at, p.id limit ${MAX_AT_ONCE}`),
      );
      return r.map((p): TaxEvent => {
        const cents = Number(p.cents);
        // The discount is shown only when this one payment paid the whole discounted bill.
        const discount = p.discount && Number(p.invoice_cents) === cents ? p.discount * 100 : 0;
        return {
          sourceKey: `payment:${p.id}`,
          kind: 'invoice',
          soldAt: new Date(p.at),
          lineKey: p.plan_id ? `plan:${p.plan_id}` : 'other',
          description: p.plan ? `Internet: ${p.plan}`.slice(0, 120) : 'Internet service',
          amountCents: cents,
          discountCents: discount,
          payCode: payCode(p.provider),
          buyerName: p.name,
          buyerPin: p.pin,
          paymentId: p.id,
          customerId: p.customer_id,
        };
      });
    });
  }

  /**
   * Refunds, reversals and payments moved to the right customer, in the order they happened. Each one
   * corrects the invoice that holds the money at that moment.
   */
  private async ispCorrections(seller: Seller): Promise<number> {
    const events = await this.scope(seller, async (tx) => {
      const todo = rowsOf<{ id: string }>(
        await tx.execute(sql`
          select distinct d.payment_id as id from tax_documents d
          where d.seller_id = ${seller.id} and d.source_key = 'payment:' || d.payment_id and (
            exists (select 1 from reversal_requests r where r.payment_id = d.payment_id and r.status in ('approved', 'completed')
              and not exists (select 1 from tax_documents x where x.seller_id = ${seller.id} and x.source_key = 'refund:' || r.id))
            or exists (select 1 from payment_decisions m where m.payment_id = d.payment_id and m.kind = 'moved'
              and not exists (select 1 from tax_documents x where x.seller_id = ${seller.id} and x.source_key = 'move:' || m.id)))
          limit ${MAX_AT_ONCE}`),
      ).map((r) => r.id);
      const out: TaxEvent[] = [];
      for (const paymentId of todo) out.push(...(await this.correctionsOf(tx, seller, paymentId)));
      return out;
    });
    return this.add(seller, 'live', events);
  }

  private async correctionsOf(tx: Tx, seller: Seller, paymentId: string): Promise<TaxEvent[]> {
    const [first] = await tx.select().from(taxDocuments).where(and(eq(taxDocuments.sellerId, seller.id), eq(taxDocuments.sourceKey, `payment:${paymentId}`)));
    const [p] = rowsOf<{ received: number }>(await tx.execute(sql`select coalesce(amount_received, amount) as received from payments where id = ${paymentId}`));
    const steps = rowsOf<{ id: string; what: 'refund' | 'move'; amount: number; at: string; reason: string | null; customer_id: string | null; name: string | null; pin: string | null }>(
      await tx.execute(sql`
        select r.id, 'refund' as what, r.amount, coalesce(r.decided_at, r.completed_at, r.created_at) as at, r.reason, null::uuid as customer_id, null as name, null as pin
        from reversal_requests r where r.payment_id = ${paymentId} and r.status in ('approved', 'completed')
        union all
        select m.id, 'move', m.amount, m.created_at, m.reason, m.to_customer_id, c.full_name, c.kra_pin
        from payment_decisions m left join customers c on c.id = m.to_customer_id where m.payment_id = ${paymentId} and m.kind = 'moved'
        order by at, id`),
    );
    const out: TaxEvent[] = [];
    let holder = { key: first.sourceKey, customerId: first.customerId, left: first.amountCents };
    let refunded = 0;
    for (const s of steps) {
      if (holder.left <= 0) break;
      const base = { soldAt: new Date(s.at), lineKey: first.lineKey, description: first.description, payCode: first.payCode, paymentId };
      if (s.what === 'refund') {
        refunded += s.amount;
        // The last shilling refunded takes the odd cents with it.
        const cents = refunded >= p.received ? holder.left : Math.min(s.amount * 100, holder.left);
        out.push({ ...base, sourceKey: `refund:${s.id}`, kind: 'credit_note', originalKey: holder.key, reason: 'Money returned or taken back', amountCents: cents, customerId: holder.customerId });
        holder.left -= cents;
      } else {
        const cents = holder.left;
        out.push({ ...base, sourceKey: `move:${s.id}`, kind: 'credit_note', originalKey: holder.key, reason: 'Payment belonged to another customer', amountCents: cents, customerId: holder.customerId });
        const key = `moved:${s.id}`;
        out.push({ ...base, sourceKey: key, kind: 'invoice', amountCents: cents, customerId: s.customer_id, buyerName: s.name, buyerPin: s.pin });
        holder = { key, customerId: s.customer_id, left: cents };
      }
    }
    return out;
  }

  /** What ISPs paid NetPort: their monthly bill, months ahead, SMS and assistant credit. Demo ISPs pay nothing real. */
  private netportInvoices(seller: Seller): Promise<TaxEvent[]> {
    return this.db.asSystem(async (tx) => {
      const r = rowsOf<{ id: string; tenant_id: string; at: string; amount: number; provider: PaymentProvider | 'manual'; kind: string; name: string; pin: string | null; number: string | null }>(
        await tx.execute(sql`
          select p.id, p.tenant_id, coalesce(p.paid_at, p.updated_at) as at, p.amount_kes as amount, p.provider, p.kind,
            coalesce(s.registered_name, t.name) as name, coalesce(s.kra_pin, ts.kra_pin) as pin, i.number
          from platform_payments p join tenants t on t.id = p.tenant_id
          left join tax_sellers s on s.tenant_id = t.id left join tenant_settings ts on ts.tenant_id = t.id left join platform_invoices i on i.id = p.invoice_id
          where p.status = 'success' and p.amount_kes > 0 and ${notDemo()} and coalesce(p.paid_at, p.updated_at) >= ${kenyaMidnight(seller.startDate!)}
            and not exists (select 1 from tax_documents d where d.seller_id = ${seller.id} and d.source_key = 'platform:' || p.id)
          order by p.created_at, p.id limit ${MAX_AT_ONCE}`),
      );
      return r.map((p): TaxEvent => {
        const line = p.kind === 'sms_credits' ? 'messages' : p.kind === 'ai_credits' ? 'ai' : 'software';
        return {
          sourceKey: `platform:${p.id}`,
          kind: 'invoice',
          soldAt: new Date(p.at),
          lineKey: `netport:${line}`,
          description: `${NETPORT_LINES[line]}${p.number ? ` (bill ${p.number})` : p.kind === 'prepay' ? ' (months ahead)' : ''}`,
          amountCents: p.amount * 100,
          payCode: payCode(p.provider),
          buyerName: p.name,
          buyerPin: p.pin?.toUpperCase(),
          platformPaymentId: p.id,
          buyerTenantId: p.tenant_id,
        };
      });
    });
  }

  /** The tax code of a line, or what the seller still has to choose. */
  static taxFor(seller: Pick<Seller, 'vatRegistered' | 'kind'>, lines: ReadonlyMap<string, Pick<Line, 'taxCode' | 'classCode'>>, lineKey: string): { taxCode: TaxCode; classCode: string } | null {
    const line = lines.get(lineKey);
    if (line && (seller.vatRegistered || line.taxCode === 'D')) return line;
    const standard = lineKey === 'netport:messages' ? CLASS_CODES.messages : lineKey.startsWith('netport:') ? CLASS_CODES.software : CLASS_CODES.internet;
    // A seller outside VAT has one answer: code D, and no VAT added.
    if (seller.vatRegistered === false) return { taxCode: 'D', classCode: line?.classCode ?? standard };
    return null;
  }

  /** Saves the missing documents and gives each its fixed number. Safe to call twice at once. */
  async add(seller: Seller, environment: TaxEnvironment, events: TaxEvent[]): Promise<number> {
    if (!events.length) return 0;
    return this.scope(seller, async (tx) => {
      const [s] = await tx.select().from(taxSellers).where(eq(taxSellers.id, seller.id)).for('update');
      const keys = [...new Set(events.flatMap((e) => [e.sourceKey, ...(e.originalKey ? [e.originalKey] : [])]))];
      const known = new Map((await tx.select().from(taxDocuments).where(and(eq(taxDocuments.sellerId, s.id), inArray(taxDocuments.sourceKey, keys)))).map((d) => [d.sourceKey, d]));
      const lines = new Map((await tx.select().from(taxLines).where(eq(taxLines.sellerId, s.id))).map((l) => [l.lineKey, l]));
      let next = s.nextNumber;
      let made = 0;
      for (const e of events) {
        if (known.has(e.sourceKey) || e.amountCents <= 0) continue;
        const original = e.originalKey ? known.get(e.originalKey) : undefined;
        if (e.kind === 'credit_note' && !original) continue;
        // A credit note repeats the tax of its invoice, whatever the seller chose since.
        const tax = original?.taxCode ? { taxCode: original.taxCode, classCode: original.classCode! } : TaxPlanner.taxFor(s, lines, e.lineKey);
        // Typed in by hand stays by hand: the provider does not know the invoice that is corrected.
        const byHand = environment === 'live' && (original?.byHand || s.mode === 'by_hand');
        const buyer = original ? { name: original.buyerName, pin: original.buyerPin } : { name: e.buyerName?.slice(0, 120) ?? null, pin: validPin(e.buyerPin) };
        const [d] = await tx
          .insert(taxDocuments)
          .values({
            tenantId: s.tenantId,
            sellerId: s.id,
            environment,
            kind: e.kind,
            number: docNumber(s.numberPrefix, next, e.kind),
            sourceKey: e.sourceKey,
            paymentId: e.paymentId,
            platformPaymentId: e.platformPaymentId,
            buyerTenantId: e.buyerTenantId ?? original?.buyerTenantId,
            customerId: e.customerId,
            runId: e.runId,
            originalId: original?.id,
            reason: e.reason,
            soldAt: e.soldAt,
            lineKey: e.lineKey,
            description: e.description,
            priceCents: e.amountCents + (e.discountCents ?? 0),
            discountCents: e.discountCents ?? 0,
            amountCents: e.amountCents,
            taxCode: tax?.taxCode,
            classCode: tax?.classCode,
            taxCents: tax ? taxInside(e.amountCents, tax.taxCode) : null,
            payCode: e.payCode,
            buyerName: buyer.name,
            buyerPin: buyer.pin,
            sellerName: s.registeredName,
            sellerPin: s.kraPin,
            sellerAddress: [s.address, s.branch].filter(Boolean).join(', ') || null,
            ...this.start(tax !== null, byHand, e.description),
            byHand,
            nextTryAt: e.soldAt,
          })
          .returning();
        known.set(e.sourceKey, d);
        next++;
        made++;
      }
      if (made) await tx.update(taxSellers).set({ nextNumber: next }).where(eq(taxSellers.id, s.id));
      return made;
    });
  }

  private start(ready: boolean, byHand: boolean, what: string): { status: TaxDocStatus; problem: string | null } {
    if (!ready) return { status: 'needs_details', problem: `Choose the KRA tax code for "${what.replace(/^Internet: /, '')}" under Tax on sales.` };
    return { status: byHand ? 'by_hand' : 'waiting', problem: null };
  }

  /** After tax codes were saved: documents that waited for one get it, and refused ones are made right. */
  async recode(seller: Seller, now = new Date()): Promise<number> {
    return this.scope(seller, async (tx) => {
      const lines = new Map((await tx.select().from(taxLines).where(eq(taxLines.sellerId, seller.id))).map((l) => [l.lineKey, l]));
      const docs = await tx.select().from(taxDocuments).where(and(eq(taxDocuments.sellerId, seller.id), inArray(taxDocuments.status, ['needs_details', 'refused'])));
      let n = 0;
      for (const d of docs.sort((a, b) => Number(a.kind === 'credit_note') - Number(b.kind === 'credit_note'))) {
        const [o] = d.originalId ? await tx.select({ taxCode: taxDocuments.taxCode, classCode: taxDocuments.classCode }).from(taxDocuments).where(eq(taxDocuments.id, d.originalId)) : [];
        const tax = o?.taxCode ? { taxCode: o.taxCode, classCode: o.classCode! } : d.originalId ? null : TaxPlanner.taxFor(seller, lines, d.lineKey);
        if (!tax || (d.status === 'refused' && tax.taxCode === d.taxCode && tax.classCode === d.classCode)) continue;
        await tx
          .update(taxDocuments)
          .set({
            taxCode: tax.taxCode,
            classCode: tax.classCode,
            taxCents: taxInside(d.amountCents, tax.taxCode),
            sellerName: seller.registeredName,
            sellerPin: seller.kraPin,
            sellerAddress: [seller.address, seller.branch].filter(Boolean).join(', ') || null,
            status: d.byHand ? 'by_hand' : 'waiting',
            problem: null,
            nextTryAt: now,
          })
          .where(eq(taxDocuments.id, d.id));
        n++;
      }
      return n;
    });
  }
}
