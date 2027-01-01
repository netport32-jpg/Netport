/** BYO SMS gateways (MASTER_PLAN §18) and marketing consent (§7.4). */
import { api } from "./api";
import type { BroadcastSegment, BroadcastSendInput } from "./admin-api";
import type { UUID } from "./types";

export type SmsRouteClass = "otp" | "transactional" | "marketing";
export const SMS_ROUTE_CLASSES: { value: SmsRouteClass; label: string; hint: string }[] = [
  { value: "otp", label: "Sign-in codes", hint: "One-time codes. Must arrive in seconds." },
  { value: "transactional", label: "Service messages", hint: "Receipts, reminders, outage notices, replies." },
  { value: "marketing", label: "Promotions", hint: "Offers to customers who opted in." },
];

export type SenderIdStatus = "registered" | "pending" | "not_registered" | "unknown";
export const SENDER_STATUS_LABEL: Record<SenderIdStatus, string> = {
  registered: "Registered with networks",
  pending: "Registration pending",
  not_registered: "Not registered",
  unknown: "Not sure",
};

export interface PresetField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  help?: string;
  pattern?: string;
  patternHint?: string;
}

export interface SmsPreset {
  key: string;
  name: string;
  docsUrl: string;
  checkedOn: string;
  fields: PresetField[];
  senderRequired: boolean;
  webhookHelp: string | null;
  supportsInbound: boolean;
  supportsDeliveryReports: boolean;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

export interface HttpSmsSpec {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  auth?: { type: "none" } | { type: "basic"; username: string; password: string } | { type: "bearer"; token: string };
  bodyFormat: "json" | "form" | "none";
  query?: Record<string, string>;
  body?: JsonValue;
  success?: { paths: string[]; equals: string[] };
  messageIdPaths?: string[];
  inbound?: { from: string; text: string };
  dlr?: { id: string; status: string; delivered: string[]; failed: string[] };
}

export interface GatewayHealth {
  ok: boolean;
  at: string;
  latencyMs: number | null;
  error: string | null;
  consecutiveFailures: number;
  cooldownUntil: string | null;
}

export interface SmsGateway {
  id: UUID;
  name: string;
  provider: string;
  providerName: string;
  spec: HttpSmsSpec | null;
  config: Record<string, string>;
  secretKeys: string[];
  senderId: string | null;
  senderIdStatus: SenderIdStatus;
  classes: SmsRouteClass[];
  priority: number;
  isActive: boolean;
  verifiedAt: string | null;
  health: GatewayHealth | null;
  webhooks: { inbound: string; deliveryReports: string } | null;
  supportsInbound: boolean;
  supportsDeliveryReports: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayConnection {
  provider: string;
  spec?: HttpSmsSpec | null;
  config: Record<string, string>;
  /** Only keys you change: a value replaces, "" clears, an absent key is kept. */
  secrets?: Record<string, string>;
  senderId?: string | null;
}

export interface GatewayTestResult {
  ok: boolean;
  reason: string | null;
  httpStatus: number | null;
  latencyMs: number;
  providerMessageId: string | null;
  response: string | null;
  activated: boolean;
  gateway: SmsGateway;
}

export interface InboundSms {
  id: UUID;
  from: string;
  customerId: UUID | null;
  keyword: string | null;
  text: string;
  action: "opt_out" | "opt_in" | "balance" | "help" | "unknown_sender" | "ignored";
  createdAt: string;
}

export interface ConsentEvent {
  granted: boolean;
  source: string;
  actorType: string;
  note: string | null;
  at: string;
}

export interface ConsentState {
  granted: boolean;
  at: string | null;
  source: string | null;
  history: ConsentEvent[];
}

export interface BroadcastAudience {
  segment: string;
  total: number;
  recipients: number;
  excludedNoConsent: number;
  /** Agreed to offers, but already got one today. */
  excludedOfferToday?: number;
  optOutFooter: string | null;
  segmentsPerMessage: number | null;
  totalSegments: number | null;
  paidWithCredits: boolean;
  eachKes: number | null;
  costKes: number | null;
  balanceKes: number | null;
  balanceWarning?: string | null;
}

export const CONSENT_SOURCE_LABEL: Record<string, string> = {
  signup: "At sign-up",
  app: "Customer, in the app",
  portal: "Customer, on the Wi-Fi page",
  staff: "Staff, on the customer's word",
  sms_stop: "Customer replied STOP",
  sms_start: "Customer replied START",
  import: "Imported",
};

export const smsGatewaysApi = {
  presets: () => api.get<SmsPreset[]>("/sms-gateways/presets"),
  list: () => api.get<SmsGateway[]>("/sms-gateways"),
  inbound: (page = 1) => api.page<InboundSms>("/sms-gateways/inbound", { page, limit: 20 }),
  preview: (spec: HttpSmsSpec, config: Record<string, string>) => api.post<{ url: string | null; error?: string }>("/sms-gateways/preview", { spec, config }),
  create: (input: GatewayConnection & { name: string; classes?: SmsRouteClass[]; priority?: number; senderIdStatus?: SenderIdStatus }) =>
    api.post<SmsGateway>("/sms-gateways", input),
  update: (id: UUID, patch: Partial<Pick<SmsGateway, "name" | "senderIdStatus" | "classes" | "priority" | "isActive">>) =>
    api.patch<SmsGateway>(`/sms-gateways/${id}`, patch),
  connection: (id: UUID, input: GatewayConnection) => api.put<SmsGateway>(`/sms-gateways/${id}/connection`, input),
  test: (id: UUID, to: string) => api.post<GatewayTestResult>(`/sms-gateways/${id}/test`, { to }),
  remove: (id: UUID) => api.del<{ ok: true }>(`/sms-gateways/${id}`),
};

export const consentApi = {
  get: (customerId: UUID) => api.get<ConsentState>(`/customers/${customerId}/marketing-consent`),
  set: (customerId: UUID, granted: boolean, note: string) =>
    api.put<{ granted: boolean; changed: boolean }>(`/customers/${customerId}/marketing-consent`, { granted, note }),
  audience: (segment: BroadcastSegment, type: BroadcastSendInput["type"], message?: string, kind?: BroadcastSendInput["kind"]) =>
    api.get<BroadcastAudience>("/broadcasts/audience", { segment, type, ...(kind ? { kind } : {}), ...(message ? { message } : {}) }),
};

/** A blank generic connector to start from (JSON POST, the most common shape among Kenyan providers). */
export const BLANK_HTTP_SPEC: HttpSmsSpec = {
  method: "POST",
  url: "https://",
  headers: {},
  auth: { type: "none" },
  bodyFormat: "json",
  body: { to: "{{to}}", message: "{{message}}", from: "{{sender}}", apikey: "{{secret.apiKey}}" },
  success: { paths: [], equals: [] },
  messageIdPaths: [],
};

const TOKEN = /\{\{\s*([a-z][a-z0-9_]*)\.([A-Za-z0-9_]+)\s*\}\}/g;

/** config.x / secret.x names a connector uses, in the order they appear. */
export function connectorKeys(spec: HttpSmsSpec): { config: string[]; secret: string[] } {
  const text = JSON.stringify([spec.url, spec.headers, spec.auth, spec.query, spec.body]);
  const config = new Set<string>();
  const secret = new Set<string>();
  for (const m of text.matchAll(TOKEN)) {
    if (m[1] === "config") config.add(m[2]);
    if (m[1] === "secret") secret.add(m[2]);
  }
  return { config: [...config], secret: [...secret] };
}
