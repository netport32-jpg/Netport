import { api } from "./api";
import type { Page } from "./types";

export type TaxStage = "hidden" | "practice" | "netport" | "chosen" | "all";
export type TaxCode = "A" | "B" | "C" | "D" | "E";
export type TaxMode = "off" | "automatic" | "by_hand";
export type TaxStep = "agreement" | "kra_signup" | "accountant";
export type TaxStatus = "needs_details" | "waiting" | "sent" | "accepted" | "refused" | "by_hand";
export type TaxFilter = "all" | "to_fix" | "waiting" | "accepted" | "by_hand";
export type CheckKey = "details" | "excise" | "hotspot" | "codes" | TaxStep | "connected" | "test" | "live";

export interface TaxDetails {
  kraPin: string | null;
  registeredName: string | null;
  address: string | null;
  branch: string | null;
  vatRegistered: boolean | null;
  chargesExcise: boolean | null;
  exciseCleared: boolean;
  hotspotSales: "each" | "leave_out" | null;
}
export interface TaxOverview {
  mode: TaxMode;
  startDate: string | null;
  details: TaxDetails;
  steps: Partial<Record<TaxStep, string>>;
  connection: { provider: string; environment: "test" | "live" | null; keyEnding: string | null; connectedAt: string | null; businessName: string | null; problem: string | null };
  checklist: { key: CheckKey; done: boolean }[];
  canStart: { automatic: boolean; by_hand: boolean };
  counts: { toFix: number; waiting: number; accepted: number; byHand: number };
  holdUp: "paused" | "first_check" | "provider" | null;
  everReal: boolean;
}
export interface TaxLine { key: string; name: string; kind: string | null; active: boolean; taxCode: TaxCode | null; classCode: string; confirmedBy: string | null }
/** What a buyer sees. */
export interface TaxPaper {
  id: string;
  number: string;
  kind: "invoice" | "credit_note";
  status: TaxStatus;
  soldAt: string;
  description: string;
  price: number;
  discount: number;
  amount: number;
  tax: number | null;
  taxCode: TaxCode | null;
  buyerName: string | null;
  buyerPin: string | null;
  sellerName: string | null;
  sellerPin: string | null;
  sellerAddress: string | null;
  reason: string | null;
  kraNumber: string | null;
  kraSerial: string | null;
  kraSignature: string | null;
  kraInternal: string | null;
  kraUrl: string | null;
  acceptedAt: string | null;
  byHand: boolean;
}
export interface TaxDoc extends TaxPaper { environment: "live" | "test" | "practice"; problem: string | null; customerId: string | null; tries: number; amountDiffers: boolean; original?: { number: string; kraNumber: string | null } | null }
export type TaxDifferenceKey = "no_invoice" | "not_accepted" | "refused" | "amount" | "missing_at_provider" | "unknown_at_provider" | "no_credit_note";
export interface TaxDay { day: string; payments: number; invoices: number; creditNotes: number; paid: number; invoiced: number; credited: number; withProvider: boolean; differences: { key: TaxDifferenceKey; count: number; numbers: string[] }[] }
export interface CustomerTax { available: boolean; kraPin: string | null; invoices: TaxPaper[] }

const enc = encodeURIComponent;
/** One seller's own pages: an ISP under /tax, NetPort itself under /platform/tax/own. */
function seller(base: string, overview: () => Promise<TaxOverview>) {
  return {
    base,
    overview,
    saveDetails: (b: Partial<Omit<TaxDetails, "exciseCleared">>) => api.put<TaxOverview>(`${base}/details`, b),
    saveStep: (step: TaxStep, done: boolean) => api.put<TaxOverview>(`${base}/steps`, { step, done }),
    lines: async () => (await api.get<{ data: TaxLine[] }>(`${base}/lines`)).data,
    saveLines: async (lines: { key: string; taxCode: TaxCode; classCode: string }[]) => (await api.put<{ data: TaxLine[] }>(`${base}/lines`, { lines })).data,
    connect: (environment: "test" | "live", apiKey: string) => api.put<TaxOverview>(`${base}/connection`, { environment, apiKey }),
    disconnect: () => api.del<TaxOverview>(`${base}/connection`),
    sendTest: () => api.post<TaxDoc>(`${base}/test`),
    setMode: (mode: TaxMode, startDate?: string) => api.put<TaxOverview>(`${base}/mode`, { mode, startDate }),
    documents: (q: { page: number; show: TaxFilter; environment: "live" | "test"; search?: string }) => api.get<Page<TaxDoc>>(`${base}/documents`, { ...q, limit: 25 }),
    document: (id: string) => api.get<TaxDoc>(`${base}/documents/${enc(id)}`),
    retry: (id: string, buyerPin?: string | null) => api.post<TaxDoc>(`${base}/documents/${enc(id)}/retry`, buyerPin === undefined ? {} : { buyerPin }),
    byHand: (id: string, b: { kraNumber: string; issuedOn: string }) => api.post<TaxDoc>(`${base}/documents/${enc(id)}/by-hand`, b),
    csv: (from: string, to: string) => api.text(`${base}/documents.csv`, { from, to }),
    days: async () => (await api.get<{ data: TaxDay[] }>(`${base}/days`)).data,
  };
}
export type TaxSellerApi = ReturnType<typeof seller>;
export const ispTax = seller("/tax", () => api.get<TaxOverview>("/tax"));
export const netportTax = seller("/platform/tax/own", async () => (await platformTax.overview()).netport!);

export const customerTax = {
  mine: () => api.get<CustomerTax>("/me/tax"),
  savePin: (kraPin: string) => api.put<{ kraPin: string | null }>("/me/tax/pin", { kraPin }),
  of: (customerId: string) => api.get<CustomerTax>(`/tax/customers/${enc(customerId)}`),
  savePinOf: (customerId: string, kraPin: string) => api.put<{ kraPin: string | null }>(`/tax/customers/${enc(customerId)}/pin`, { kraPin }),
  fromNetport: async () => (await api.get<{ data: TaxPaper[] }>("/tax/from-netport")).data,
};

export interface StageCheck { key: string; label: string; ok: boolean; byHand: boolean; detail: string | null }
export interface PracticeRun { id: string; status: "running" | "passed" | "failed"; payments: number; results: { key: string; label: string; ok: boolean; detail: string }[]; byName: string; startedAt: string; finishedAt: string | null }
export interface TaxIsp { tenantId: string; name: string; allowed: boolean; mode: TaxMode; environment: "test" | "live" | null; everReal: boolean; chargesExcise: boolean | null; exciseCleared: boolean; problem: string | null; toFix: number; waiting: number; accepted: number; daysWithDifferences: number }
export interface PlatformTax {
  stage: TaxStage;
  paused: boolean;
  pauseReason: string | null;
  pausedAt: string | null;
  firstWeekLimit: number;
  checks: Record<Exclude<TaxStage, "hidden">, StageCheck[]>;
  runs: PracticeRun[];
  log: { id: string; what: "stage" | "pause" | "isp" | "proof" | "limit" | "approval"; from: string | null; to: string; reason: string; missing: string[]; byName: string; at: string }[];
  isps: TaxIsp[];
  waitingFirst: { sellerId: string; name: string; document: TaxDoc }[];
  netport: TaxOverview | null;
}
const P = "/platform/tax";
export const platformTax = {
  overview: () => api.get<PlatformTax>(P),
  setStage: (stage: TaxStage, reason: string, withoutChecks: boolean) => api.put<PlatformTax>(`${P}/stage`, { stage, reason, withoutChecks }),
  setPause: (paused: boolean, reason: string) => api.put<PlatformTax>(`${P}/pause`, { paused, reason }),
  setLimit: (limit: number) => api.put<PlatformTax>(`${P}/limit`, { limit }),
  setProof: (key: string, confirmed: boolean, note: string) => api.put<PlatformTax>(`${P}/proofs`, { key, confirmed, note }),
  setIsp: (id: string, b: { allowed?: boolean; exciseCleared?: boolean; reason: string }) => api.put<PlatformTax>(`${P}/isps/${enc(id)}`, b),
  approveFirst: (sellerId: string) => api.post<PlatformTax>(`${P}/sellers/${enc(sellerId)}/approve-first`),
  practice: () => api.post<PracticeRun>(`${P}/practice`),
};
