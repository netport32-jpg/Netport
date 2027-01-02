import { api } from "@/lib/api";
import type { SaasReceivingPublic } from "@/lib/admin-api";

export interface SmsWallet {
  balanceKes: number;
  /** One SMS of up to 160 characters. */
  priceKes: number;
  /** About how many SMS the balance pays for. */
  messagesLeft: number;
  lowBalanceKes: number;
  lowBalance: boolean;
  /** `ok` too for an ISP whose own gateways send everything. */
  level?: "ok" | "low" | "urgent" | "empty";
}
export interface SmsWalletDetail extends SmsWallet {
  usedThisMonthKes: number;
  sentThisMonth: number;
  /** Verified gateways of the ISP's own: the NetPort balance is then only a fallback. */
  ownGateways: number;
  platformFallback: boolean;
  minTopUpKes: number;
}

export type MessageResult = "waiting" | "sent" | "delivered" | "not_delivered" | "no_balance" | "demo" | "unsure";
export type MessageType = "code" | "notice" | "broadcast" | "offer" | "team" | "other";

export interface SentMessage {
  id: string;
  channel: "sms" | "email";
  type: MessageType;
  toMasked: string;
  customer: { id: string; name: string | null; accountNumber: string | null } | null;
  text: string | null;
  /** A code, a password or a private link: its text is never kept. */
  hidden: boolean;
  result: MessageResult;
  reason: string | null;
  error: string | null;
  parts: number;
  costKes: number | null;
  ownGateway: boolean;
  deliveredAt: string | null;
  resendOfId: string | null;
  resentAt: string | null;
  canResend: boolean;
  createdAt: string;
}
export interface MessageFilters {
  search?: string;
  type?: MessageType;
  channel?: "sms" | "email";
  result?: MessageResult | "problem";
  from?: string;
  to?: string;
}
export interface Refused { id: string; reason: string }
export interface ResendPreview { messages: number; parts: number; costKes: number; enough: boolean; balanceWarning?: string | null; mayArriveTwice: number; refused: Refused[] }

export interface WalletEntry {
  id: string;
  direction: "credit" | "debit";
  reason: string;
  amountKes: number;
  balanceAfterKes: number | null;
  parts: number;
  note: string | null;
  createdAt: string;
}
export interface BalanceWarningSettings {
  lowBalanceKes: number;
  /** Null: one warning only. */
  urgentBalanceKes: number | null;
  staffIds: string[];
  sms: boolean;
  staff: { id: string; name: string; email: string }[];
  minKes: number;
  maxKes: number;
  priceKes: number;
  /** What a usual day costs. Null: too little history. */
  perDayKes: number | null;
  used: boolean;
}
export interface MessageSettings { senderId: string | null; platformFallback: boolean }

/** Every query about messages starts with this, so a payment or a send refreshes them together. */
export const MESSAGES_KEY = ["admin", "messages"] as const;

export const messagesApi = {
  wallet: () => api.get<{ sms: SmsWalletDetail; receiving: SaasReceivingPublic }>("/saas-billing/sms-credits"),
  page: (q: MessageFilters & { page: number; limit: number }) => api.page<SentMessage>("/messaging/delivery-logs", { ...q }),
  exportCsv: (q: MessageFilters) => api.text("/messaging/delivery-logs/export.csv", { ...q }),
  previewResend: (ids: string[]) => api.post<ResendPreview>("/messaging/resend/preview", { ids }),
  resend: (ids: string[]) => api.post<{ queued: number; refused: Refused[] }>("/messaging/resend", { ids }),
  entries: (q: { page: number; limit: number }) => api.page<WalletEntry>("/messaging/credits/ledger", q),
  warnings: () => api.get<BalanceWarningSettings>("/messaging/warnings"),
  saveWarnings: (b: Partial<Pick<BalanceWarningSettings, "lowBalanceKes" | "urgentBalanceKes" | "staffIds" | "sms">>) => api.patch<BalanceWarningSettings>("/messaging/warnings", b),
  settings: () => api.get<MessageSettings>("/messaging/settings"),
  saveSettings: (b: Partial<MessageSettings>) => api.patch<MessageSettings>("/messaging/settings", b),
};

/** "KES 1,198.80", for sentences. */
export const kesText = (n: number) => `${n < 0 ? "-" : ""}KES ${Math.abs(n).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** What sending costs, for compose screens. Null cost: the ISP's own gateway sends it. */
export function smsCostText(recipients: number, parts: number, costKes: number | null, balanceKes: number | null): string {
  const people = `${recipients.toLocaleString("en-KE")} message${recipients === 1 ? "" : "s"}`;
  const size = parts > 1 ? `, each as long as ${parts} SMS` : "";
  if (costKes === null) return `${people}${size}. Sent through your own SMS gateway, so NetPort charges nothing.`;
  return `${people}${size}: ${kesText(costKes)}.${balanceKes === null ? "" : ` You have ${kesText(balanceKes)}.`}`;
}
