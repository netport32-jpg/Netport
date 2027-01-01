import { api } from "./api";

export interface ConnectionCheck {
  cause: string;
  title: string;
  text: string;
  step: "pay" | "resume" | "wait" | "restart" | "support" | "none";
  until: string | null;
  /** What the check found, to attach to a support request. */
  finding: string;
  checkedAt: string;
}

/** "Why am I offline?": one cause from what the server really knows, or "We don't know yet". */
export const connectionCheckApi = {
  mine: () => api.get<ConnectionCheck>("/me/connection-check"),
  forCustomer: (id: string) => api.get<ConnectionCheck>(`/customers/${id}/connection-check`),
};
