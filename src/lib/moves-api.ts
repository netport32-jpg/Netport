/** Moving house: the customer's side (/me/move) and the ISP's (/house-moves). */
import { api } from "./api";
import { REQUESTS_KEY } from "./connection-requests-api";
import type { JobStatus } from "./operations-api";
import type { UUID } from "./types";
import type { StatusTone } from "@/components/ui/status-badge";

export type MoveStatus = "new" | "offered" | "accepted" | "booked" | "done" | "not_covered" | "cancelled";
export type MoveStage = "open" | "all" | MoveStatus;

interface MoveBase {
  id: UUID;
  ref: string;
  status: MoveStatus;
  area: string;
  address: string | null;
  moveDate: string;
  phone: string;
  notes: string | null;
  /** Null until the ISP answers; 0 is free. */
  feeKes: number | null;
  feePaid: boolean;
  refundPercent: number;
  refundedKes: number;
  offerNote: string | null;
  visitStart: string | null;
  visitEnd: string | null;
  canCancel: boolean;
  closeReason: string | null;
  closedBy: "customer" | "staff" | "system" | null;
  createdAt: string;
  answeredAt: string | null;
  acceptedAt: string | null;
  bookedAt: string | null;
  doneAt: string | null;
  closedAt: string | null;
}
export interface MyMove extends MoveBase {
  /** The unpaid bill for the move. */
  invoiceId: UUID | null;
  technician: string | null;
  hasPin: boolean;
}
export interface HouseMove extends MoveBase {
  customer: { id: UUID; fullName: string; phone: string; accountNumber: string };
  from: { area: string | null; address: string | null };
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  hasPin: boolean;
  plan: string | null;
  planStatus: string | null;
  expiresAt: string | null;
  pausedUntil: string | null;
  jobId: UUID | null;
  jobRef: string | null;
  jobStatus: JobStatus | null;
  technicianName: string | null;
}
export interface MoveInput {
  area: string;
  address: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  moveDate: string;
  phone: string;
  notes: string | null;
}

export const MY_MOVE_KEY = ["me", "move"] as const;
type Mine = { move: MyMove | null };
export const myMoveApi = {
  get: () => api.get<Mine>("/me/move"),
  ask: (b: MoveInput) => api.post<Mine>("/me/move", b),
  accept: (id: UUID, feeKes: number) => api.post<Mine>(`/me/move/${id}/accept`, { feeKes }),
  cancel: (id: UUID) => api.post<Mine>(`/me/move/${id}/cancel`, {}),
};

/** Under the requests key, so a live signal about requests refreshes moves too. */
export const MOVES_KEY = [...REQUESTS_KEY, "moves"] as const;
export const moveKey = (id: UUID) => [...MOVES_KEY, "one", id] as const;
const act = (id: UUID, action: string, b: object) => api.post<HouseMove>(`/house-moves/${id}/${action}`, b);
export const movesApi = {
  page: (q: { status: MoveStage; search?: string; page?: number; limit?: number }) => api.page<HouseMove>("/house-moves", q),
  get: (id: UUID) => api.get<HouseMove>(`/house-moves/${id}`),
  offer: (id: UUID, feeKes: number, note: string | null) => act(id, "offer", { feeKes, note }),
  notCovered: (id: UUID, note?: string) => act(id, "not-covered", note ? { note } : {}),
  cancel: (id: UUID, reason: string, customerAsked: boolean) => act(id, "cancel", { reason, customerAsked }),
  book: (id: UUID, b: { assigneeId: UUID | null; scheduledStart: string | null; scheduledEnd: string | null; notes: string | null }) => act(id, "book", b),
  pause: (id: UUID, days: number) => act(id, "pause", { days }),
};

/** As the ISP reads it. */
export const MOVE_STATUS: Record<MoveStatus, { label: string; tone: StatusTone }> = {
  new: { label: "New", tone: "info" },
  offered: { label: "Waiting for their yes", tone: "warning" },
  accepted: { label: "Ready to book", tone: "primary" },
  booked: { label: "Visit booked", tone: "info" },
  done: { label: "Moved", tone: "success" },
  not_covered: { label: "Not covered", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};
export const isOpenMove = (m: Pick<MoveBase, "status">) => m.status === "new" || m.status === "offered" || m.status === "accepted" || m.status === "booked";

/** The same sum the server does: whole shillings, rounded for the customer. */
export const refundOf = (feeKes: number, percent: number) => Math.min(feeKes, Math.ceil((feeKes * percent) / 100));
/** What a customer gets back if they cancel, in words, before they agree to a fee. */
export function refundWords(feeKes: number, percent: number): string {
  const back = refundOf(feeKes, percent);
  if (back === 0) return "Once paid, this fee is not returned if you cancel.";
  return back === feeKes ? "If you cancel before the visit, all of it goes back to your account." : `If you cancel before the visit, KES ${back.toLocaleString("en-KE")} goes back to your account.`;
}
