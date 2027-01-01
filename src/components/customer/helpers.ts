import type { LeftToPay } from "@/lib/types";

/** Small subscriber-portal helpers — keep strings short for Kiswahili later. */

export function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
  const el = document.createElement("textarea");
  el.value = value;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.left = "-9999px";
  document.body.appendChild(el);
  el.select();
  document.execCommand("copy");
  document.body.removeChild(el);
  return Promise.resolve();
}

/** Normalise a Kenyan phone / WhatsApp number to digits for wa.me links. */
export function whatsappHref(raw: string | undefined | null, text?: string): string | null {
  if (!raw?.trim()) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 9) return null;
  let n = digits;
  if (n.startsWith("0")) n = `254${n.slice(1)}`;
  else if (n.startsWith("7") || n.startsWith("1")) n = `254${n}`;
  const base = `https://wa.me/${n}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

export function telHref(raw: string | undefined | null): string | null {
  if (!raw?.trim()) return null;
  const digits = raw.replace(/[^\d+]/g, "");
  return digits ? `tel:${digits}` : null;
}

export function formatKesPlain(amount: number): string {
  return `KES ${amount.toLocaleString("en-KE")}`;
}

/** Short Kenyan-style date: "Thu 27 Nov" or "27 Nov 2026". */
export function formatAppDate(iso: string, withYear = false): string {
  const d = new Date(iso);
  if (withYear) {
    return d.toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" });
  }
  return d.toLocaleDateString("en-KE", { weekday: "short", day: "numeric", month: "short" });
}

export function expiryLabel(days: number | null): string {
  if (days === null) return "Starts after first payment";
  if (days < 0) return `Expired ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ago`;
  if (days === 0) return "Expires today";
  if (days === 1) return "Expires tomorrow";
  return `${days} days left`;
}

export function scoreWifiPassword(p: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  let score = 0;
  if (p.length >= 8) score++;
  if (p.length >= 12) score++;
  if (/[A-Z]/.test(p) && /[a-z]/.test(p)) score++;
  if (/\d/.test(p)) score++;
  if (/[^A-Za-z0-9]/.test(p)) score++;
  const clamped = Math.min(4, score) as 0 | 1 | 2 | 3 | 4;
  const labels = ["Weak", "Weak", "Fair", "Good", "Strong"] as const;
  return { score: clamped, label: labels[clamped] };
}

/** The server's "left to pay", when there is something to tell: it is asked for now, or part of it was paid early. */
export function leftToShow(left: LeftToPay | null | undefined): LeftToPay | null {
  return left && left.amount > 0 && (left.dueNow || left.credit > 0) ? left : null;
}

export function buildReceiptText(opts: {
  ispName: string;
  accountNumber: string;
  amount: number;
  amountReceived?: number | null;
  providerRef?: string | null;
  planName?: string | null;
  paidAt?: string | null;
  method?: string;
  /** From the server; above 0 only after a part payment. */
  leftToPay?: number;
}): string {
  const lines = [
    `${opts.ispName} — payment receipt`,
    `Account: ${opts.accountNumber}`,
    opts.planName ? `Plan: ${opts.planName}` : null,
    `Amount: ${formatKesPlain(opts.amountReceived ?? opts.amount)}`,
    opts.leftToPay ? `Left to pay: ${formatKesPlain(opts.leftToPay)}` : null,
    opts.providerRef ? `M-Pesa / ref: ${opts.providerRef}` : null,
    opts.method ? `Method: ${opts.method}` : null,
    opts.paidAt ? `Paid: ${formatAppDate(opts.paidAt, true)}` : null,
    "",
    "This is a payment confirmation, not a KRA tax invoice.",
  ];
  return lines.filter((l) => l !== null).join("\n");
}

export function buildPayInstructionsText(opts: {
  ispName: string;
  amount: number;
  paybill?: string | null;
  till?: string | null;
  account?: string | null;
  type?: "paybill" | "till";
}): string {
  const lines = [`Pay ${opts.ispName}`, `Amount: ${formatKesPlain(opts.amount)}`];
  if (opts.type === "till" && opts.till) {
    lines.push(`Till: ${opts.till}`);
  } else {
    if (opts.paybill) lines.push(`Paybill: ${opts.paybill}`);
    if (opts.account) lines.push(`Account: ${opts.account}`);
  }
  lines.push("", "Part payments stay on your account. Your internet renews when the full price is paid.");
  return lines.join("\n");
}

export const ROUTER_CMD_LABEL: Record<string, string> = {
  queued: "Queued",
  running: "Applying…",
  queued_at_device: "Queued on router",
  applied: "Applied",
  failed: "Failed",
  skipped: "Skipped",
};
