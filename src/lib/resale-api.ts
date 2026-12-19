/**
 * Wi-Fi access vouchers and resellers (MASTER_PLAN §5.5, §30.2). Mirrors backend/src/resale.
 */
import { api } from "./api";
import type { UUID } from "./types";

export type VoucherStatus = "unused" | "sold" | "active" | "expired" | "void";
export type VoucherCharset = "numeric" | "letters" | "mixed";
export type VoucherMode = "single" | "user_pin";
export type VoucherValidity = "first_use" | "fixed_window" | "use_by";

export interface CodeStyle {
  charset: VoucherCharset;
  length: number;
  prefix: string;
}

export interface VoucherBatch {
  id: UUID;
  name: string;
  notes: string | null;
  planId: UUID;
  planName: string;
  planPrice: number;
  quantity: number;
  codeStyle: CodeStyle;
  mode: VoucherMode;
  validity: VoucherValidity;
  windowStart: string | null;
  windowEnd: string | null;
  useBy: string | null;
  deviceLimit: number | null;
  nasIds: UUID[];
  siteIds: UUID[];
  faceValue: number | null;
  resellerId: UUID | null;
  resellerName: string | null;
  wholesalePrice: number | null;
  status: "active" | "void";
  printedAt: string | null;
  createdAt: string;
  counts: Record<VoucherStatus, number>;
  redeemedPct: number;
}

export interface BatchInput {
  name: string;
  notes?: string;
  planId: UUID;
  quantity: number;
  codeStyle?: CodeStyle;
  mode?: VoucherMode;
  validity?: VoucherValidity;
  windowStart?: string;
  windowEnd?: string;
  useBy?: string;
  deviceLimit?: number;
  nasIds?: UUID[];
  siteIds?: UUID[];
  faceValue?: number;
  resellerId?: UUID;
}

export interface VoucherCode {
  id: UUID;
  serial: number;
  code: string;
  display: string;
  pin: string | null;
  status: VoucherStatus;
  expiresAt: string | null;
}

export interface VoucherStats {
  counts: Record<VoucherStatus, number>;
  unredeemedValue: number;
  redeemed24h: number;
  failedAttempts24h: number;
}

export interface SaleResult {
  voucherId: UUID;
  code: string;
  display: string;
  pin: string | null;
  planName: string;
  charged: number;
  balance: number | null;
}

export interface VoucherLookup {
  id: UUID;
  serial: number;
  last3: string;
  status: VoucherStatus;
  soldTo: string | null;
  soldAt: string | null;
  firstUsedAt: string | null;
  expiresAt: string | null;
  batchName: string;
  planName: string;
  resellerName: string | null;
  redeemedAt: string | null;
  devices: number;
}

export const accessVouchersApi = {
  stats: () => api.get<VoucherStats>("/access-vouchers/stats"),
  batches: (q: { resellerId?: UUID; status?: "active" | "void"; before?: string } = {}) => api.get<VoucherBatch[]>("/access-vouchers/batches", q),
  batch: (id: UUID) => api.get<VoucherBatch>(`/access-vouchers/batches/${id}`),
  create: (batch: BatchInput, idempotencyKey: string) => api.post<VoucherBatch>("/access-vouchers/batches", { batch, idempotencyKey }),
  codes: (id: UUID, opts: { markPrinted?: boolean; unusedOnly?: boolean } = {}) =>
    api.get<{ batchId: UUID; codes: VoucherCode[] }>(`/access-vouchers/batches/${id}/codes`, {
      ...(opts.markPrinted ? { markPrinted: "true" } : {}),
      ...(opts.unusedOnly ? { unusedOnly: "true" } : {}),
    }),
  voidBatch: (id: UUID, refund: boolean) => api.post<{ voided: number; refunded: number }>(`/access-vouchers/batches/${id}/void`, { refund }),
  extend: (id: UUID, b: { useBy?: string; windowEnd?: string }) => api.post<{ extended: true }>(`/access-vouchers/batches/${id}/extend`, b),
  voidCode: (id: UUID, refund = false) => api.post<{ voided: true; refunded: number }>(`/access-vouchers/vouchers/${id}/void`, { refund }),
  lookup: (code: string) => api.post<VoucherLookup>("/access-vouchers/lookup", { code }),
  sell: (b: { planId: UUID; phone: string; idempotencyKey: string }) => api.post<SaleResult>("/access-vouchers/sell", b),
};

// ---------------------------------------------------------------- resellers

export type ResellerModel = "wholesale" | "commission";

export interface CatalogItem {
  planId: UUID;
  name: string;
  price: number;
  unitPrice: number;
  validityUnit: "minutes" | "hours" | "days" | "months";
  validityValue: number;
  speedMbps: number;
  dataCapMb: number | null;
  deviceLimit: number;
}

export interface Reseller {
  id: UUID;
  name: string;
  phone: string;
  email: string | null;
  accountRef: string;
  model: ResellerModel;
  discountPct: number;
  creditLimit: number;
  siteIds: UUID[];
  status: "active" | "suspended";
  notes: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  balance: number;
  stock: number;
  sold30d: number;
  redeemed30d: number;
  liability: number;
  wrongSiteRedemptions: number;
}

export interface ResellerDetail extends Reseller {
  catalog: CatalogItem[];
}

export interface ResellerInput {
  name: string;
  phone: string;
  email?: string;
  model?: ResellerModel;
  discountPct?: number;
  creditLimit?: number;
  siteIds?: UUID[];
  notes?: string;
}

export interface LedgerEntry {
  id: UUID;
  amount: number;
  kind: "topup" | "batch_purchase" | "consignment_sale" | "adjustment" | "refund" | "payout";
  note: string | null;
  batchId: UUID | null;
  createdAt: string;
}

export interface ResellerReport {
  totals: {
    resellers: number;
    active: number;
    stock: number;
    sold30d: number;
    voucherLiability: number;
    walletsHeld: number;
    owedByResellers: number;
    wrongSiteRedemptions: number;
  };
  leaderboard: Reseller[];
  bySite: { siteId: UUID | null; siteName: string; redeemed: number }[];
}

export const resellersApi = {
  list: () => api.get<Reseller[]>("/resellers"),
  report: () => api.get<ResellerReport>("/resellers/report"),
  get: (id: UUID) => api.get<ResellerDetail>(`/resellers/${id}`),
  ledger: (id: UUID) => api.get<LedgerEntry[]>(`/resellers/${id}/ledger`),
  create: (b: ResellerInput) => api.post<ResellerDetail & { temporaryPassword: string }>("/resellers", b),
  update: (id: UUID, b: Partial<ResellerInput> & { status?: "active" | "suspended" }) => api.patch<ResellerDetail>(`/resellers/${id}`, b),
  resetPassword: (id: UUID) => api.post<{ temporaryPassword: string }>(`/resellers/${id}/reset-password`),
  entry: (id: UUID, b: { kind: "topup" | "payout" | "adjustment"; amount: number; note?: string; idempotencyKey: string }) =>
    api.post<{ balance: number }>(`/resellers/${id}/entries`, b),
  prices: (id: UUID, prices: { planId: UUID; price: number | null }[]) => api.put<CatalogItem[]>(`/resellers/${id}/prices`, { prices }),
};

// ---------------------------------------------------------------- the reseller's own app

export interface ResellerMe {
  profile: Reseller & { passwordMustChange: boolean };
  catalog: CatalogItem[];
  stockByPlan: { planId: UUID; planName: string; stock: number }[];
  soldToday: number;
}

export interface ResellerSale {
  id: UUID;
  serial: number;
  last3: string;
  status: VoucherStatus;
  soldTo: string | null;
  soldAt: string | null;
  firstUsedAt: string | null;
  expiresAt: string | null;
  planName: string;
}

export const resellerAppApi = {
  me: () => api.get<ResellerMe>("/reseller/me"),
  changePassword: (currentPassword: string, newPassword: string) => api.post<{ success: true }>("/reseller/password", { currentPassword, newPassword }),
  ledger: () => api.get<LedgerEntry[]>("/reseller/ledger"),
  batches: () => api.get<VoucherBatch[]>("/reseller/batches"),
  codes: (id: UUID) => api.get<{ batchId: UUID; codes: VoucherCode[] }>(`/reseller/batches/${id}/codes`),
  buy: (b: { planId: UUID; quantity: number; faceValue?: number; name?: string; idempotencyKey: string }) =>
    api.post<{ batch: VoucherBatch; balance: number }>("/reseller/batches", b),
  sell: (b: { planId: UUID; phone: string; idempotencyKey: string }) => api.post<SaleResult>("/reseller/sell", b),
  sales: () => api.get<ResellerSale[]>("/reseller/sales"),
  voidCode: (id: UUID) => api.post<{ voided: true }>(`/reseller/vouchers/${id}/void`),
};

export const LEDGER_LABEL: Record<LedgerEntry["kind"], string> = {
  topup: "Top-up",
  batch_purchase: "Bought vouchers",
  consignment_sale: "Voucher sold",
  adjustment: "Adjustment",
  refund: "Refund",
  payout: "Payout",
};
