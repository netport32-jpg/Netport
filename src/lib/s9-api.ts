/** Sprint 9 (MASTER_PLAN §9.3, §19, §20): usage & statements, support assistant, inbox, WhatsApp, Android app. */
import { api } from "./api";
import type { Page, UUID } from "./types";
import type { PermissionCode } from "./rbac";

// ---------------------------------------------------------------- usage (§20)

export interface UsageSession {
  id: UUID;
  startedAt: string;
  endedAt: string | null;
  live: boolean;
  durationSeconds: number;
  downloadBytes: number;
  uploadBytes: number;
  device: string | null;
  ip: string | null;
  router: string;
  site: string | null;
  disconnectReason: string | null;
}

export interface LiveUsage {
  online: boolean;
  sessions: UsageSession[];
  profile: { plan: string; downMbps: number; upMbps: number; status: string } | null;
}

export type UsageGranularity = "day" | "week" | "month";

export interface UsageChart {
  granularity: UsageGranularity;
  /** Accounting arrives every few minutes; totals are close, not to the byte. */
  approximate: true;
  buckets: { start: string; downloadBytes: number; uploadBytes: number; seconds: number }[];
  topHours: { hour: number; bytes: number }[];
  devices: { device: string; bytes: number; sessions: number; lastSeen: string }[];
}

export type StatementFormat = "csv" | "pdf";

const qs = (q: Record<string, string | number | undefined>) =>
  Object.entries(q)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");

/** `base` is "/me" for the subscriber, or "/customers/:id" for staff. */
export const usageApi = (base: string) => {
  const sessionsPath = base === "/me" ? "/me/sessions" : `${base}/usage/sessions`;
  const chartPath = base === "/me" ? "/me/usage" : `${base}/usage`;
  return {
    sessions: (page = 1, limit = 20) => api.page<UsageSession>(sessionsPath, { page, limit }),
    live: () => api.get<LiveUsage>("/me/sessions/live"),
    chart: (granularity: UsageGranularity) => api.get<UsageChart>(chartPath, { granularity }),
    statement: (from: string, to: string, format: StatementFormat) => api.blob(`${base}/statement?${qs({ from, to, format })}`),
  };
};

export const receiptPdf = (paymentId: UUID, asStaff = false) => api.blob(`${asStaff ? "" : "/me"}/payments/${paymentId}/receipt.pdf`);

export function saveBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Native share sheet with the PDF where supported (Android/iOS), else a download. */
export async function shareOrSave(filename: string, blob: Blob, title: string) {
  const file = new File([blob], filename, { type: blob.type || "application/pdf" });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title });
      return;
    } catch (err) {
      if ((err as DOMException).name === "AbortError") return;
    }
  }
  saveBlob(filename, blob);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${Math.max(m, seconds > 0 ? 1 : 0)}m`;
}

// ---------------------------------------------------------------- in-app chat (§19.4)

export type ChatAuthor = "customer" | "agent" | "staff" | "event";

export interface MyChat {
  assistantOn: boolean;
  persona: string | null;
  conversation: { id: UUID; status: ConversationStatus; waitingForReply: boolean } | null;
  messages: { seq: number; author: ChatAuthor; staffName: string | null; body: string; createdAt: string }[];
}

export const myChatApi = {
  get: (after = 0) => api.get<MyChat>("/me/assistant", { after }),
  send: (text: string) => api.post<MyChat>("/me/assistant/messages", { text }),
};

// ---------------------------------------------------------------- inbox (§9.3)

export type ConversationStatus = "agent" | "waiting" | "human" | "closed";
export type InboxView = "waiting" | "mine" | "open" | "closed";
export const SEE_INBOX: PermissionCode[] = ["inbox.view"];

export interface ConversationSummary {
  id: UUID;
  channel: "whatsapp" | "app";
  status: ConversationStatus;
  outcome: string | null;
  customerId: UUID | null;
  customerName: string | null;
  accountNumber: string | null;
  identifiedBy: "phone" | "otp" | "session" | null;
  waPhone: string | null;
  waName: string | null;
  assigneeId: UUID | null;
  assigneeName: string | null;
  handoffReason: string | null;
  handoffAt: string | null;
  creditsUsed: number;
  model: string | null;
  replyWindowEndsAt: string | null;
  lastMessageAt: string;
  createdAt: string;
  closedAt: string | null;
  lastMessage?: string | null;
  lastAuthor?: ChatAuthor | null;
}

export interface InboxMessage {
  id: UUID;
  seq: number;
  author: ChatAuthor;
  staffName: string | null;
  body: string;
  actions: { tool: string; ok: boolean; summary: string }[];
  deliveryStatus: string | null;
  createdAt: string;
}

export type ConversationDetail = ConversationSummary & { messages: InboxMessage[] };
export type InboxPage = Page<ConversationSummary> & { counts: Partial<Record<ConversationStatus, number>> };

export const inboxApi = {
  list: (view: InboxView, search?: string, page = 1, limit = 50) => api.get<InboxPage>("/inbox", { view, search: search || undefined, page, limit }),
  get: (id: UUID) => api.get<ConversationDetail>(`/inbox/${id}`),
  forCustomer: (customerId: UUID) => api.get<ConversationSummary[]>(`/inbox/customers/${customerId}`),
  take: (id: UUID) => api.post<ConversationDetail>(`/inbox/${id}/take`),
  reply: (id: UUID, body: string) => api.post<ConversationDetail>(`/inbox/${id}/reply`, { body }),
  release: (id: UUID) => api.post<ConversationDetail>(`/inbox/${id}/release`),
  close: (id: UUID) => api.post<ConversationDetail>(`/inbox/${id}/close`),
};

// ---------------------------------------------------------------- assistant settings & usage (§19.2)

export interface AssistantSettings {
  enabled: boolean;
  /** NetPort has stopped AI for every ISP. */
  pausedByNetport?: boolean;
  answerWhatsapp: boolean;
  answerApp: boolean;
  tier: "standard" | "advanced";
  keyMode: "managed" | "byo";
  byoProvider: AiProviderId;
  byoKeySet: boolean;
  byoModel: string | null;
  persona: string;
  instructions: string;
  monthlyCapCredits: number | null;
  conversationCapCredits: number;
  retentionDays: number;
  /** WhatsApp welcome menu: answers greetings and fixed choices without the AI. */
  welcomeMenu: WelcomeMenu;
  model: string;
  models: { id: string; label: string }[];
  providers: { id: AiProviderId; label: string; keyHint: string; keysUrl: string; suggestedModel: string }[];
  balanceCredits: number;
  monthSpentCredits: number;
  /** Own-key use this month at Anthropic's list price. */
  monthByoCredits: number;
}

export type AiProviderId = "anthropic" | "openai" | "gemini" | "xai" | "deepseek" | "mistral" | "openrouter";

export interface KnowledgeSource {
  id: UUID;
  kind: "text" | "file" | "url";
  title: string;
  url: string | null;
  status: "ready" | "failed";
  error: string | null;
  chars: number;
  refreshedAt: string | null;
  createdAt: string;
}

export const knowledgeApi = {
  list: () => api.get<{ sources: KnowledgeSource[]; totalChars: number; maxChars: number }>("/assistant/knowledge"),
  addText: (title: string, body: string) => api.post<KnowledgeSource>("/assistant/knowledge/text", { title, body }),
  addUrl: (url: string) => api.post<KnowledgeSource>("/assistant/knowledge/url", { url }),
  addFile: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return api.upload<KnowledgeSource>("/assistant/knowledge/file", fd);
  },
  refresh: (id: UUID) => api.post<KnowledgeSource>(`/assistant/knowledge/${id}/refresh`),
  remove: (id: UUID) => api.del<{ ok: true }>(`/assistant/knowledge/${id}`),
  search: (query: string) => api.post<{ title: string; url: string | null; content: string }[]>("/assistant/knowledge/search", { query }),
};

export type AssistantSettingsPatch = Partial<
  Pick<AssistantSettings, "enabled" | "answerWhatsapp" | "answerApp" | "tier" | "keyMode" | "byoProvider" | "byoModel" | "persona" | "instructions" | "monthlyCapCredits" | "conversationCapCredits" | "retentionDays" | "welcomeMenu">
> & { byoKey?: string | null };

export interface WelcomeMenuItem {
  title: string;
  /** answer: send a fixed reply (no AI); ask: the assistant answers; agent: a person takes over. */
  action: "answer" | "ask" | "agent";
  answer?: string;
}
export interface WelcomeMenu {
  enabled: boolean;
  greeting: string;
  items: WelcomeMenuItem[];
}

export interface AssistantUsage {
  days: number;
  conversations: number;
  open: number;
  handedOff: number;
  resolvedByAssistant: number;
  resolvedByStaff: number;
  resolutionRate: number | null;
  creditsSpent: number;
  modelCalls: number;
  costPerResolvedCredits: number | null;
  cacheHitRate: number | null;
  daily: { day: string; conversations: number; handed: number }[];
}

export interface LedgerRow {
  id: UUID;
  reason: "usage" | "topup" | "adjustment" | "refund";
  credits: number;
  balanceAfter: number;
  conversationId: UUID | null;
  model: string | null;
  note: string | null;
  createdAt: string;
}

export const assistantApi = {
  settings: () => api.get<AssistantSettings>("/assistant/settings"),
  update: (patch: AssistantSettingsPatch) => api.patch<AssistantSettings>("/assistant/settings", patch),
  testKey: () => api.post<{ ok: boolean; model?: string; error?: string }>("/assistant/settings/test-key"),
  providerModels: () => api.get<{ models: string[] }>("/assistant/settings/provider-models"),
  usage: (days = 30) => api.get<AssistantUsage>("/assistant/usage", { days }),
  ledger: () => api.get<LedgerRow[]>("/assistant/credits/ledger"),
};

/** Credits are KES cents. */
export const creditsToKes = (credits: number) => credits / 100;

// ---------------------------------------------------------------- WhatsApp (§19.1)

export type WhatsappProvider = "meta" | "dialog360" | "twilio";
export type WhatsappProviderConnect =
  | { provider: "dialog360"; apiKey: string; displayPhone: string }
  | { provider: "twilio"; accountSid: string; authToken: string; fromNumber: string };

export type WhatsappStatus =
  | { connected: false; available: boolean; appId: string | null; configId: string | null; graphVersion: string }
  | {
      connected: true;
      available: boolean;
      appId: string | null;
      configId: string | null;
      graphVersion: string;
      status: "connected" | "error" | "disconnected";
      provider: WhatsappProvider;
      /** 360dialog / Twilio: where the provider sends messages (Twilio needs it pasted in). */
      webhookUrl: string | null;
      displayPhone: string | null;
      verifiedName: string | null;
      wabaId: string | null;
      phoneNumberId: string;
      lastError: string | null;
      connectedAt: string;
      lastInboundAt: string | null;
    };

export const whatsappApi = {
  status: () => api.get<WhatsappStatus>("/whatsapp"),
  connect: (body: { code: string; wabaId: string; phoneNumberId: string; businessId?: string }) => api.post<WhatsappStatus>("/whatsapp/connect", body),
  connectProvider: (body: WhatsappProviderConnect) => api.post<WhatsappStatus>("/whatsapp/connect-provider", body),
  disconnect: () => api.del<WhatsappStatus>("/whatsapp"),
};

// ---------------------------------------------------------------- Android app (§20 TWA)

export interface AndroidApp {
  configured: boolean;
  packageName: string | null;
  suggestedPackageName: string;
  certFingerprints: string[];
  versionCode: number | null;
  apkUrl: string | null;
  builtAt: string | null;
  host: string | null;
  manifestUrl: string;
  assetLinksReady: boolean;
}

export const androidAppApi = {
  get: () => api.get<AndroidApp>("/tenant/android-app"),
  save: (body: { packageName: string; certFingerprints: string[]; apkUrl?: string | null }) => api.put<AndroidApp>("/tenant/android-app", body),
};

// ---------------------------------------------------------------- platform (§9.4)

export interface PlatformAssistantRow {
  tenantId: UUID;
  name: string;
  enabled: boolean;
  tier: "standard" | "advanced";
  balanceCredits: number;
  monthSpentCredits: number;
  monthProviderCostUsd: number;
  monthConversations: number;
}

export interface AiSwitch { off: boolean; reason: string | null; changedBy: string | null; changedAt: string | null }

export const platformAssistantApi = {
  aiSwitch: () => api.get<AiSwitch>("/platform/assistant/switch"),
  setAi: (on: boolean, reason: string) => api.post<AiSwitch>(`/platform/assistant/switch/${on ? "on" : "off"}`, { reason }),
  usage: () => api.get<PlatformAssistantRow[]>("/platform/assistant/usage"),
  credit: (tenantId: UUID, credits: number, note?: string) => api.post<{ balanceCredits: number }>(`/platform/assistant/tenants/${tenantId}/credit`, { credits, note }),
};
