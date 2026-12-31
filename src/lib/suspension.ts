import type { SuspensionReason } from "./types";

export const SUSPENSION_LABELS: Record<SuspensionReason, string> = {
  non_payment: "Not paid",
  abuse: "Abuse or breaking the rules",
  other: "Another reason",
};

/** What a payment does while suspended, as staff read it. */
export const suspensionEffect = (reason: SuspensionReason | null | undefined): string =>
  reason === "abuse" || reason === "other"
    ? "Payments are kept as credit. Only staff can switch them back on."
    : "They are switched back on when they pay what they owe.";
