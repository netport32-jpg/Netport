import type { SalesLine } from '../database/schema';

export interface DocumentTotals {
  /** Before VAT. */
  subtotal: number;
  taxAmount: number;
  /** What the customer pays. */
  total: number;
  lines: (SalesLine & { amount: number })[];
}

/**
 * Totals for an invoice or quote, in whole shillings. Inclusive prices: VAT is the part of each
 * taxable amount at rate/(100+rate). Exclusive: VAT is added on top. Exempt lines carry none.
 * VAT is worked out on the taxable sum, not per line, so rounding can't drift a shilling per line.
 */
export function documentTotals(lines: SalesLine[], rateBp: number, inclusive: boolean): DocumentTotals {
  const priced = lines.map((l) => ({ ...l, amount: Math.round(l.quantity * l.unitPrice) }));
  const taxable = priced.filter((l) => l.taxable).reduce((n, l) => n + l.amount, 0);
  const all = priced.reduce((n, l) => n + l.amount, 0);
  if (rateBp <= 0) return { subtotal: all, taxAmount: 0, total: all, lines: priced };
  if (inclusive) {
    const taxAmount = Math.round((taxable * rateBp) / (10_000 + rateBp));
    return { subtotal: all - taxAmount, taxAmount, total: all, lines: priced };
  }
  const taxAmount = Math.round((taxable * rateBp) / 10_000);
  return { subtotal: all, taxAmount, total: all + taxAmount, lines: priced };
}

/** VAT inside an inclusive amount (subscriber invoices); same formula as the invoices_apply_vat trigger. */
export const vatInside = (amount: number, rateBp: number) => (rateBp > 0 ? Math.round((amount * rateBp) / (10_000 + rateBp)) : 0);
