import { api } from "./api";

export type PolicyDocument = "terms" | "privacy" | "refunds" | "processing";
export interface RecordRule { key: "closed_tickets" | "message_records" | "activity_log"; label: string; keep: string; enabled: boolean; changedBy: string | null; changedAt: string | null; wouldRemove: number; keptByHold: number }
export interface LegalHold { id: string; tenantId: string; customerId: string | null; reason: string; placedBy: string; placedAt: string }
export interface Holds { isps: (LegalHold & { tenantName: string })[]; customerHolds: { tenantId: string; tenantName: string; customers: number }[] }
export interface PolicyNotices { isps: number; noticeDays: Record<PolicyDocument, number>; sent: { id: string; document: PolicyDocument; appliesOn: string; summary: string; sentTo: number; sentBy: string; sentAt: string }[]; failed?: string[] }

const enc = encodeURIComponent;
export const recordsApi = {
  rules: async () => (await api.get<{ data: RecordRule[] }>("/platform/records/rules")).data,
  setRule: async (key: RecordRule["key"], enabled: boolean) => (await api.put<{ data: RecordRule[] }>("/platform/records/rules", { key, enabled })).data,
  holds: () => api.get<Holds>("/platform/records/holds"),
  hold: (tenantId: string, reason: string) => api.post<Holds>("/platform/records/holds", { tenantId, reason }),
  release: (id: string, reason: string) => api.post<Holds>(`/platform/records/holds/${enc(id)}/release`, { reason }),
  notices: () => api.get<PolicyNotices>("/platform/records/notices"),
  notify: (b: { document: PolicyDocument; appliesOn: string; summary: string }) => api.post<PolicyNotices>("/platform/records/notices", b),
  customerHold: async (id: string) => (await api.get<{ hold: LegalHold | null }>(`/customers/${enc(id)}/legal-hold`)).hold,
  holdCustomer: async (id: string, reason: string) => (await api.post<{ hold: LegalHold | null }>(`/customers/${enc(id)}/legal-hold`, { reason })).hold,
  releaseCustomer: async (id: string, reason: string) => (await api.post<{ hold: LegalHold | null }>(`/customers/${enc(id)}/legal-hold/release`, { reason })).hold,
};
