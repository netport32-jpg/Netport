/** Statement uploads (preview, import, past imports, undo, differences) and asking M-Pesa for missed payments. */
import { api } from "./api";
import type { UUID } from "./types";

export type StatementProvider = "mpesa" | "bank";
/** What a line did, or would do. */
export type StatementOutcome = "credited" | "claim" | "recorded" | "held" | "unmatched" | "small" | "error";
export type StatementTotals = Record<StatementOutcome, { count: number; amount: number }>;

export interface StatementInput {
  csv: string;
  provider: StatementProvider;
  fileName?: string;
  accountId?: UUID;
  /** One per preview: pressing Confirm twice is one import. */
  requestKey?: UUID;
}

interface StatementCustomer {
  id: UUID;
  name: string;
  accountNumber: string;
}

export interface StatementPreview {
  provider: StatementProvider;
  accounts: { id: UUID; name: string }[];
  /** The Paybill or Till this file is for, when it is known. */
  accountId: UUID | null;
  periodFrom: string | null;
  periodTo: string | null;
  payments: number;
  ignored: number;
  totals: StatementTotals;
  errors: { line: number; code: string | null; message: string }[];
  lines: {
    line: number;
    code: string;
    amount: number;
    paidAt: string | null;
    accountRef: string | null;
    payer: string | null;
    outcome: StatementOutcome;
    customer: StatementCustomer | null;
  }[];
  linesLeftOut: number;
  importedBefore: { id: UUID; at: string; by: string | null; undone: boolean } | null;
}

export interface StatementImport {
  id: UUID;
  provider: StatementProvider;
  account: string | null;
  fileName: string | null;
  status: "running" | "completed" | "stopped";
  periodFrom: string | null;
  periodTo: string | null;
  importedBy: string | null;
  createdAt: string;
  /** Lines with money in. */
  payments: number;
  ignored: number;
  totals: StatementTotals;
  /** Payments an undo would look at. */
  undoable: number;
  undo: {
    status: "requested" | "running" | "done";
    reason: string | null;
    requestedBy: string | null;
    requestedAt: string | null;
    decidedBy: string | null;
    undoneAt: string | null;
    reversed: number;
    withdrawn: number;
    kept: number;
  } | null;
}
export interface StatementImportDetail extends StatementImport {
  errors: { line: number; code: string | null; message: string }[];
}

export interface StatementLine {
  line: number;
  code: string | null;
  amount: number | null;
  paidAt: string | null;
  accountRef: string | null;
  outcome: StatementOutcome;
  message: string | null;
  customer: StatementCustomer | null;
  undoResult: "reversed" | "withdrawn" | "kept" | null;
  undoMessage: string | null;
}

export interface StatementDifferences {
  periodFrom: string | null;
  periodTo: string | null;
  accountKnown: boolean;
  notInStatement: { total: number; rows: { paymentId: UUID; code: string | null; amount: number; paidAt: string | null; customer: StatementCustomer | null }[] };
  notInNetport: { total: number; rows: { line: number; code: string | null; amount: number | null; paidAt: string | null; message: string | null }[] };
  differentAmount: { total: number; rows: { line: number; code: string; amount: number; recorded: number; customer: StatementCustomer | null }[] };
  days: { day: string; statement: number; credited: number; waiting: number; difference: number }[];
}

export interface MissedPaymentCheck {
  accountId: UUID;
  accountName: string;
  number: string | null;
  enabled: boolean;
  nominatedNumber: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  lastRecoveredAt: string | null;
  recoveredCount: number;
  gapFrom: string | null;
  gapTo: string | null;
}

const base = "/payments/statements";
export const statementsApi = {
  preview: (b: StatementInput) => api.post<StatementPreview>(`${base}/preview`, b),
  import: (b: StatementInput) => api.post<StatementImportDetail>(`${base}/import`, b),
  page: (q: { page?: number; limit?: number; undo?: "requested" } = {}) => api.page<StatementImport>(base, { ...q }),
  get: (id: UUID) => api.get<StatementImportDetail>(`${base}/${id}`),
  lines: (id: UUID, q: { page?: number; limit?: number; outcome?: StatementOutcome } = {}) => api.page<StatementLine>(`${base}/${id}/lines`, { ...q }),
  differences: (id: UUID) => api.get<StatementDifferences>(`${base}/${id}/differences`),
  requestUndo: (id: UUID, reason: string) => api.post<StatementImportDetail>(`${base}/${id}/undo`, { reason }),
  approveUndo: (id: UUID) => api.post<StatementImportDetail>(`${base}/${id}/undo/approve`, {}),
  rejectUndo: (id: UUID) => api.post<StatementImportDetail>(`${base}/${id}/undo/reject`, {}),
};

export const missedPaymentsApi = {
  list: () => api.list<MissedPaymentCheck>("/payments/missed"),
  set: (accountId: UUID, b: { enabled: boolean; nominatedNumber?: string }) => api.put<MissedPaymentCheck>(`/payments/missed/${accountId}`, b),
  check: (accountId: UUID) => api.post<MissedPaymentCheck>(`/payments/missed/${accountId}/check`, {}),
};
