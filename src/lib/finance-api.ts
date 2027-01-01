import { api } from "@/lib/api";
import type { Page } from "@/lib/types";

export type DocKind = "invoice" | "quote";
export type DocStatus = "draft" | "sent" | "paid" | "void" | "accepted" | "declined" | "converted";

export interface SalesLine {
  description: string;
  quantity: number;
  unitPrice: number;
  taxable: boolean;
  amount?: number;
}

export interface BillTo {
  name: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  kraPin?: string | null;
}

export interface SalesDocument {
  id: string;
  kind: DocKind;
  number: string;
  status: DocStatus;
  customerId: string | null;
  billTo: BillTo;
  issueDate: string;
  dueDate: string | null;
  lines: (SalesLine & { amount: number })[];
  pricesIncludeTax: boolean;
  taxRateBp: number;
  subtotal: number;
  taxAmount: number;
  total: number;
  amountPaid: number;
  balance: number;
  notes: string | null;
  sourceQuoteId: string | null;
  sentAt: string | null;
  paidAt: string | null;
  createdAt: string;
  seller?: { kraPin: string | null; footer: string | null };
}

export interface DocumentInput {
  kind: DocKind;
  customerId?: string | null;
  billTo?: BillTo | null;
  issueDate: string;
  dueDate?: string | null;
  lines: SalesLine[];
  pricesIncludeTax?: boolean;
  taxRateBp?: number;
  notes?: string | null;
}

export interface TaxSettings {
  vatEnabled: boolean;
  vatRateBp: number;
  pricesIncludeVat: boolean;
  kraPin: string | null;
  invoiceFooter: string | null;
}

export const EXPENSE_CATEGORIES = {
  bandwidth: "Bandwidth / upstream",
  equipment: "Equipment",
  salaries: "Salaries & wages",
  transport: "Transport & fuel",
  rent: "Rent",
  power: "Power & generators",
  licences: "Licences & fees (CA, county)",
  marketing: "Marketing",
  netport: "NetPort plan",
  sms: "Message top-ups",
  other: "Other",
} as const;
export type ExpenseCategory = keyof typeof EXPENSE_CATEGORIES;

export interface ExpenseRow {
  id: string;
  source: "netport" | "own";
  spentOn: string;
  category: ExpenseCategory;
  vendor: string | null;
  description: string;
  amount: number;
  taxAmount: number;
  reference: string | null;
  editable: boolean;
}

export interface ExpenseReport {
  range: { from: string; to: string };
  rows: ExpenseRow[];
  totals: { all: number; netport: number; own: number; inputVat: number; byCategory: Partial<Record<ExpenseCategory, number>> };
}

export interface VatSummary {
  range: { from: string; to: string };
  settings: TaxSettings;
  sales: { subscriberInvoices: { count: number; gross: number; vat: number }; ownInvoices: { count: number; gross: number; vat: number } };
  purchases: { count: number; gross: number; vat: number };
  outputVat: number;
  inputVat: number;
  netVatDue: number;
}

export const financeApi = {
  tax: () => api.get<TaxSettings>("/finance/tax"),
  setTax: (b: Partial<TaxSettings>) => api.put<TaxSettings>("/finance/tax", b),
  vat: (r: { from: string; to: string }) => api.get<VatSummary>("/finance/vat-summary", r),
  documents: (q: { kind: DocKind; status?: DocStatus; search?: string; page?: number }) =>
    api.get<Page<SalesDocument> & { summary: { outstanding: number; paid: number; drafts: number } }>("/finance/documents", { limit: 25, ...q }),
  document: (id: string) => api.get<SalesDocument>(`/finance/documents/${id}`),
  createDocument: (b: DocumentInput) => api.post<SalesDocument>("/finance/documents", b),
  updateDocument: (id: string, b: Partial<Omit<DocumentInput, "kind">>) => api.patch<SalesDocument>(`/finance/documents/${id}`, b),
  setStatus: (id: string, status: "sent" | "paid" | "void" | "accepted" | "declined") => api.post<SalesDocument>(`/finance/documents/${id}/status`, { status }),
  convert: (id: string) => api.post<SalesDocument>(`/finance/documents/${id}/convert`),
  deleteDocument: (id: string) => api.del(`/finance/documents/${id}`),
  expenses: (r: { from: string; to: string }) => api.get<ExpenseReport>("/finance/expenses", r),
  addExpense: (b: Omit<ExpenseRow, "id" | "source" | "editable">) => api.post<ExpenseRow>("/finance/expenses", b),
  updateExpense: (id: string, b: Partial<Omit<ExpenseRow, "id" | "source" | "editable">>) => api.patch<ExpenseRow>(`/finance/expenses/${id}`, b),
  deleteExpense: (id: string) => api.del(`/finance/expenses/${id}`),
};

/** Same maths as the server (finance/totals.ts), for the live preview while typing. */
export function documentTotals(lines: SalesLine[], rateBp: number, inclusive: boolean) {
  const amounts = lines.map((l) => Math.round((Number(l.quantity) || 0) * (Number(l.unitPrice) || 0)));
  const taxable = lines.reduce((n, l, i) => n + (l.taxable ? amounts[i] : 0), 0);
  const all = amounts.reduce((n, a) => n + a, 0);
  if (rateBp <= 0) return { subtotal: all, taxAmount: 0, total: all };
  if (inclusive) {
    const taxAmount = Math.round((taxable * rateBp) / (10_000 + rateBp));
    return { subtotal: all - taxAmount, taxAmount, total: all };
  }
  const taxAmount = Math.round((taxable * rateBp) / 10_000);
  return { subtotal: all, taxAmount, total: all + taxAmount };
}

export const kes = (n: number) => `KES ${Math.round(n).toLocaleString("en-KE")}`;

export function downloadCsv(name: string, rows: (string | number | null | undefined)[][]) {
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** YYYY-MM-DD in the browser's own time zone (the ISP's office). */
export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const PERIODS = {
  this_month: "This month",
  last_month: "Last month",
  this_quarter: "This quarter",
  this_year: "This year",
  last_12: "Last 12 months",
  custom: "Custom",
} as const;
export type PeriodKey = keyof typeof PERIODS;

export function periodDates(k: Exclude<PeriodKey, "custom">, now = new Date()): { from: string; to: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const to = isoDay(now);
  switch (k) {
    case "this_month":
      return { from: isoDay(new Date(y, m, 1)), to };
    case "last_month":
      return { from: isoDay(new Date(y, m - 1, 1)), to: isoDay(new Date(y, m, 0)) };
    case "this_quarter":
      return { from: isoDay(new Date(y, m - (m % 3), 1)), to };
    case "this_year":
      return { from: isoDay(new Date(y, 0, 1)), to };
    case "last_12":
      return { from: isoDay(new Date(y, m - 11, 1)), to };
  }
}
