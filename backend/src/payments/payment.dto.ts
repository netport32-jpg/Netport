import type { invoices, payments, reversalRequests } from '../database/schema';

type PaymentRow = typeof payments.$inferSelect;
type InvoiceRow = typeof invoices.$inferSelect;
type ReversalRow = typeof reversalRequests.$inferSelect;

export interface PaymentDto {
  id: string;
  ispId: string;
  customerId: string | null;
  invoiceId: string | null;
  amount: number;
  amountReceived: number | null;
  /** The provider's exact amount when it was not a whole number of shillings. */
  amountReceivedExact: number | null;
  currency: 'KES';
  provider: PaymentRow['provider'];
  method: PaymentRow['method'];
  status: PaymentRow['status'];
  /** M-Pesa receipt / bank reference. */
  providerRef: string | null;
  /** A code typed by a customer, staff or another system: a claim, not proof. */
  claimedRef: string | null;
  /** The payment this one repeats (status 'duplicate'). */
  duplicateOfId: string | null;
  /** Waiting for staff: may be the same money as this payment. */
  heldAgainstId: string | null;
  phone: string | null;
  accountReference: string | null;
  payerName: string | null;
  description: string;
  failureReason: string | null;
  createdAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  /** Present only on the initiate response. */
  customerMessage?: string;
  /** Online checkout: send the customer here to pay. */
  checkoutUrl?: string;
}

export function toPaymentDto(p: PaymentRow, extra?: { customerMessage?: string; checkoutUrl?: string }): PaymentDto {
  return {
    id: p.id,
    ispId: p.tenantId,
    customerId: p.customerId,
    invoiceId: p.invoiceId,
    amount: p.amount,
    amountReceived: p.amountReceived,
    amountReceivedExact: p.amountReceivedCents !== null && p.amountReceivedCents % 100 !== 0 ? p.amountReceivedCents / 100 : null,
    currency: 'KES',
    provider: p.provider,
    method: p.method,
    status: p.status,
    providerRef: p.providerReceipt,
    claimedRef: p.claimedReference,
    duplicateOfId: p.duplicateOfId,
    heldAgainstId: p.status === 'pending_approval' ? p.heldAgainstId : null,
    phone: p.phone,
    accountReference: p.accountReference,
    payerName: p.payerName,
    description: p.description,
    failureReason: p.failureReason,
    createdAt: p.createdAt.toISOString(),
    completedAt: p.paidAt?.toISOString() ?? null,
    expiresAt: p.expiresAt?.toISOString() ?? null,
    ...(extra?.customerMessage ? { customerMessage: extra.customerMessage } : {}),
    ...(extra?.checkoutUrl ? { checkoutUrl: extra.checkoutUrl } : {}),
  };
}

export interface InvoiceDto {
  id: string;
  number: string;
  customerId: string;
  planId: string | null;
  kind: InvoiceRow['kind'];
  subtotal: number;
  discount: number;
  amount: number;
  taxAmount: number;
  taxRateBp: number;
  status: InvoiceRow['status'];
  periodDays: number;
  description: string;
  dueAt: string;
  paidAt: string | null;
  createdAt: string;
}

export function toInvoiceDto(i: InvoiceRow): InvoiceDto {
  return {
    id: i.id,
    number: i.number,
    customerId: i.customerId,
    planId: i.planId,
    kind: i.kind,
    subtotal: i.subtotal,
    discount: i.discount,
    amount: i.amount,
    /** VAT included in amount (0 when the ISP isn't VAT-registered). */
    taxAmount: i.taxAmount,
    taxRateBp: i.taxRateBp,
    status: i.status,
    periodDays: i.periodDays,
    description: i.description,
    dueAt: i.dueAt.toISOString(),
    paidAt: i.paidAt?.toISOString() ?? null,
    createdAt: i.createdAt.toISOString(),
  };
}

export function toReversalDto(r: ReversalRow) {
  return {
    id: r.id,
    paymentId: r.paymentId,
    amount: r.amount,
    reason: r.reason,
    status: r.status,
    requestedById: r.requestedById,
    source: r.source,
    selfApproved: r.selfApproved,
    decidedById: r.decidedById,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decisionNote: r.decisionNote,
    completedAt: r.completedAt?.toISOString() ?? null,
    completionReference: r.completionReference,
    createdAt: r.createdAt.toISOString(),
  };
}
