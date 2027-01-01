import { api } from "./api";
import type { UUID } from "./types";

export interface PaymentStep {
  key: "received" | "matched" | "credited" | "online";
  /** waiting: moves on by itself; stuck: somebody must do something; skipped: not part of this payment. */
  state: "done" | "waiting" | "stuck" | "skipped";
  at: string | null;
  text: string;
  next: string | null;
}
export interface PaymentStepsView {
  paymentId: UUID;
  steps: PaymentStep[];
  note: string | null;
}

/** What became of one payment. The server gives staff and customers the same steps, in their own words. */
export const paymentSteps = (id: UUID, asStaff: boolean) => api.get<PaymentStepsView>(`${asStaff ? "" : "/me"}/payments/${id}/steps`);
