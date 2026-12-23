import { api } from "./api";
import type { FeedbackKind, NetportFeedback } from "./platform-types";

/** The ISP's own ideas and reports to NetPort (backend/src/feedback). */
export const netportFeedbackApi = {
  list: async () => (await api.page<NetportFeedback>("/netport-feedback")).data,
  create: (b: { kind: FeedbackKind; area: string; title: string; body: string; page?: string | null }) => api.post<NetportFeedback>("/netport-feedback", b),
};
export const navPinsApi = {
  get: () => api.get<{ pins: string[] }>("/workspace/nav-pins"),
  set: (pins: string[]) => api.put<{ pins: string[] }>("/workspace/nav-pins", { pins }),
};
