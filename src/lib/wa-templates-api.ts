import { api } from "./api";

export type WaTemplateStatus = "draft" | "pending" | "approved" | "rejected" | "paused";
export type WaParam = "name" | "plan" | "amount" | "account" | "paybill" | "due_date";
export interface WaTemplate {
  id: string;
  eventKey: string;
  name: string;
  language: "en" | "sw";
  category: string;
  body: string;
  params: WaParam[];
  status: WaTemplateStatus;
  providerRef: string | null;
  rejectionReason: string | null;
  submittedAt: string | null;
  preview: string;
}
export interface WaPreset {
  eventKey: string;
  label: string;
  params: WaParam[];
  body: { en: string; sw: string };
}
export interface WaTemplateList {
  whatsappFirst: boolean;
  data: WaTemplate[];
  presets: WaPreset[];
  provider: "meta" | "dialog360" | "twilio" | null;
  sample: Record<WaParam, string>;
}

/** Messages → Message templates → WhatsApp notices (backend/src/whatsapp/wa-templates.*). */
export const waTemplatesApi = {
  list: () => api.get<WaTemplateList>("/whatsapp/templates"),
  save: (b: { eventKey: string; language: "en" | "sw"; body: string; params: WaParam[] }) => api.put<WaTemplate>("/whatsapp/templates", b),
  submit: (id: string) => api.post<WaTemplate>(`/whatsapp/templates/${id}/submit`),
  twilioSid: (id: string, sid: string) => api.post<WaTemplate>(`/whatsapp/templates/${id}/twilio-sid`, { sid }),
  setWhatsappFirst: (enabled: boolean) => api.put<{ whatsappFirst: boolean }>("/whatsapp/templates/whatsapp-first", { enabled }),
  refresh: () => api.post<WaTemplateList>("/whatsapp/templates/refresh"),
  remove: (id: string) => api.del(`/whatsapp/templates/${id}`),
};
