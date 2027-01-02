import type { StatusTone } from "@/components/ui/status-badge";
import type { TaxCode, TaxDifferenceKey, TaxStatus } from "@/lib/tax-api";

export const CODE_NAMES: Record<TaxCode, string> = {
  B: "B: VAT 16%",
  A: "A: exempt from VAT",
  C: "C: zero-rated, VAT 0%",
  E: "E: VAT 8%",
  D: "D: you are not registered for VAT",
};
export const CODE_RATES: Record<TaxCode, number> = { A: 0, B: 16, C: 0, D: 0, E: 8 };

export const STATUS: Record<TaxStatus, { label: string; tone: StatusTone; hint: string }> = {
  needs_details: { label: "Needs a tax code", tone: "warning", hint: "Choose the KRA tax code of this package. It is sent right after." },
  waiting: { label: "Waiting to be sent", tone: "info", hint: "It goes to KRA by itself." },
  sent: { label: "At KRA", tone: "info", hint: "Sent. KRA has not answered yet." },
  accepted: { label: "Accepted by KRA", tone: "success", hint: "Done. It can no longer be changed." },
  refused: { label: "Refused", tone: "danger", hint: "Put the reason right, then send it again." },
  by_hand: { label: "Type in at KRA", tone: "warning", hint: "Make this invoice at KRA yourself, then write its KRA number here." },
};

export const DIFFERENCES: Record<TaxDifferenceKey, string> = {
  no_invoice: "Payments without an invoice",
  not_accepted: "Not accepted by KRA yet",
  refused: "Refused by KRA",
  amount: "The amount is not the same",
  missing_at_provider: "We say accepted, but the provider does not have it",
  unknown_at_provider: "The provider has one that we do not know",
  no_credit_note: "Refunds without a credit note",
};

export const KRA_PIN = /^[AP]\d{9}[A-Z]$/;
export const PIN_HINT = "A letter (A or P), nine digits and a letter, like P051234567X";
export const cleanPin = (v: string) => v.replace(/\s+/g, "").toUpperCase();
export const kes2 = (n: number) => `KES ${n.toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
