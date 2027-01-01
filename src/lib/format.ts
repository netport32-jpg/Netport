/** Centralized formatters — KES by default, easy to override per ISP. */

export function formatCurrency(amount: number, currency = "KES", locale = "en-KE") {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    // Kenyan English writes "Ksh"; the rest of the app says "KES".
    currencyDisplay: "code",
    maximumFractionDigits: 0,
  }).format(amount);
}

/** A URL filter value that looks like an enum member; anything else falls back. */
export function urlEnum<T extends string>(raw: string | null, fallback: T): T {
  return raw && /^[a-z_]{2,30}$/.test(raw) ? (raw as T) : fallback;
}

export function formatDate(iso: string, opts: Intl.DateTimeFormatOptions = { dateStyle: "medium" }) {
  return new Intl.DateTimeFormat("en-KE", opts).format(new Date(iso));
}

export function daysUntil(iso: string): number {
  const diff = new Date(iso).getTime() - Date.now();
  return Math.ceil(diff / 86400000);
}

export function relativeTime(iso: string): string {
  const diffSec = (new Date(iso).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const abs = Math.abs(diffSec);
  if (abs < 60) return rtf.format(Math.round(diffSec), "second");
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), "hour");
  if (abs < 2592000) return rtf.format(Math.round(diffSec / 86400), "day");
  return rtf.format(Math.round(diffSec / 2592000), "month");
}

const RAILS: Record<string, string> = {
  c2b: "Paybill / Till",
  stk: "Phone prompt",
  mpesa: "M-Pesa",
  paystack: "Paystack",
  cash: "Cash",
  bank: "Bank",
  manual: "Recorded by staff",
  voucher: "Voucher",
  reseller: "Reseller",
};

/** "c2b" -> "Paybill / Till": how a payment came in, in words an ISP uses. */
export const railLabel = (code: string) => RAILS[code] ?? code.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
