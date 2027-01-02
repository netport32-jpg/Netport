/** Changing many customers at once: preview, confirm, approve, undo. */
import { api } from "./api";
import type { AccountStatus, UUID } from "./types";

export const BULK_MAX = 500;
export type BulkAction = "plan" | "area" | "expiry" | "suspend" | "reactivate" | "message";
export type BulkParams =
  | { action: "plan"; planId: UUID; planName?: string; when: "now" | "next_renewal" }
  | { action: "area"; area: string }
  | { action: "expiry"; mode: "add"; days: number }
  | { action: "expiry"; mode: "until"; until: string }
  | { action: "suspend"; why: "non_payment" | "abuse" | "other" }
  | { action: "reactivate" }
  | { action: "message"; title: string; body: string; inApp: boolean; sms: boolean };
export interface CustomerFilters {
  search?: string;
  status?: AccountStatus;
  planId?: UUID;
  area?: string;
  expiry?: "ended" | "week" | "later";
}
export type BulkWho = { ids: UUID[] } | { filter: CustomerFilters; exclude?: UUID[] };
export interface BulkValues {
  plan?: string | null;
  area?: string | null;
  expiresAt?: string | null;
  status?: AccountStatus;
}
interface BulkCustomer {
  customerId: UUID;
  fullName: string;
  accountNumber: string;
  before: BulkValues;
  after: BulkValues | null;
  moneyKes: number;
}
export interface BulkPreview {
  fingerprint: string;
  change: number;
  skip: number;
  moneyKes: number;
  needsApproval: boolean;
  aloneUpTo: number;
  sms: { parts: number; costKes: number | null; balanceKes: number | null; balanceWarning: string | null } | null;
  rows: (BulkCustomer & { skip: string | null })[];
}
export type BulkStatus = "requested" | "approved" | "applying" | "done" | "rejected" | "cancelled" | "undoing" | "undone" | "expired";
export type BulkItemStatus = "pending" | "done" | "skipped" | "failed" | "undone" | "kept";
export interface BulkChange {
  id: UUID;
  ref: string;
  action: BulkAction;
  params: BulkParams;
  reason: string;
  status: BulkStatus;
  changeCount: number;
  moneyKes: number;
  createdById: UUID | null;
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  finishedAt: string | null;
  undoUntil: string | null;
  undoBy: string | null;
  undoneAt: string | null;
  counts: Record<BulkItemStatus, number>;
}
export interface BulkDetail extends BulkChange {
  items: (BulkCustomer & { status: BulkItemStatus; note: string | null })[];
}

const P = "/customer-changes";
export const bulkApi = {
  preview: (who: BulkWho, params: BulkParams) => api.post<BulkPreview>(`${P}/preview`, { who, params }),
  create: (b: { who: BulkWho; params: BulkParams; fingerprint: string; requestKey: string; reason: string }) => api.post<BulkDetail>(P, b),
  list: (page = 1) => api.page<BulkChange>(P, { page, limit: 25 }),
  get: (id: UUID) => api.get<BulkDetail>(`${P}/${id}`),
  act: (id: UUID, what: "approve" | "reject" | "cancel" | "undo") => api.post<BulkDetail>(`${P}/${id}/${what}`),
  areas: () => api.list<{ area: string; customers: number }>("/customers/areas"),
};

/** What a change does, in one line. */
export function describeChange(p: BulkParams): string {
  switch (p.action) {
    case "plan":
      return `Move to ${p.planName ?? "another package"}${p.when === "now" ? " now" : " at the next renewal"}`;
    case "area":
      return `Set the area to ${p.area}`;
    case "expiry":
      return p.mode === "add" ? `Add ${p.days} ${p.days === 1 ? "day" : "days"}` : `Move the expiry date to ${new Date(p.until).toLocaleDateString("en-KE", { dateStyle: "medium" })}`;
    case "suspend":
      return "Suspend";
    case "reactivate":
      return "Reactivate";
    case "message":
      return `Send "${p.title}"`;
  }
}

/** What each action needs besides customers.bulk: the same permission as doing it to one customer. */
export const BULK_NEEDS = {
  plan: "customers.edit",
  area: "customers.edit",
  expiry: "customers.extend",
  suspend: "customers.suspend",
  reactivate: "customers.suspend",
  message: "broadcasts.send",
} as const;
