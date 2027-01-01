import { api } from "./api";

/** Closing an ISP's NetPort account (Terms, section 13). */
export interface ClosingView {
  closesAt: string;
  exportUntil: string;
  onTrial: boolean;
  unpaidKes: number;
  unusedCreditKes: number;
  messageMoneyKes: number;
  request: { id: string; status: "waiting" | "closed"; reason: string | null; requestedBy: string; requestedAt: string; closedAt: string | null } | null;
}
export interface ClosingRequest {
  id: string;
  tenantId: string;
  tenantName: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  status: "waiting" | "cancelled" | "closed" | "reopened";
  reason: string | null;
  requestedBy: string;
  requestedAt: string;
  closesAt: string;
  exportUntil: string;
  endedAt: string | null;
  endedBy: string | null;
  endedNote: string | null;
}

export const closingApi = {
  view: () => api.get<ClosingView>("/saas-billing/closing"),
  /** Asks for the sign-in code first when needed (see request() in api.ts). */
  request: (reason?: string) => api.post<ClosingView>("/saas-billing/closing", reason ? { reason } : {}),
  cancel: () => api.post<ClosingView>("/saas-billing/closing/cancel", {}),
  // NetPort's team
  list: async () => (await api.get<{ data: ClosingRequest[] }>("/platform/closing-requests")).data,
  reopen: (id: string, note?: string) => api.post<{ status: "reopened" }>(`/platform/closing-requests/${id}/reopen`, note ? { note } : {}),
};
