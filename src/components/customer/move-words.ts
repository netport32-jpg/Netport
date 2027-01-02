import type { MyMove } from "@/lib/moves-api";

/** Where the move stands, as the customer reads it. */
export function moveHeadline(m: Pick<MyMove, "status" | "invoiceId" | "feeKes">): string {
  switch (m.status) {
    case "new":
      return "We are checking if we reach your new place";
    case "offered":
      return "We can move you. Please agree to the price";
    case "accepted":
      return m.invoiceId ? "Agreed. Pay the moving fee" : "Agreed. We will book the visit";
    case "booked":
      return "Your move is booked";
    case "done":
      return "You have moved";
    case "not_covered":
      return "We don't reach your new place yet";
    case "cancelled":
      return "Your move was cancelled";
  }
}
