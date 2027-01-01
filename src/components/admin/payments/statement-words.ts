import type { StatementOutcome } from "@/lib/statements-api";
import type { StatusTone } from "@/components/ui/status-badge";

/** What happened to a line, before and after the import. */
export const OUTCOMES: { key: StatementOutcome; will: string; did: string; tone: StatusTone; hint: string }[] = [
  { key: "credited", will: "Will be added to a customer", did: "Added to a customer", tone: "success", hint: "The account number is one of your customers." },
  { key: "claim", will: "Confirms what a customer reported", did: "Confirmed a customer's report", tone: "success", hint: "A customer typed this code. The money is real, so it is added." },
  { key: "recorded", will: "Already in NetPort", did: "Was already in NetPort", tone: "neutral", hint: "Nothing is added again." },
  { key: "held", will: "Possible repeat, your team decides", did: "Possible repeat", tone: "warning", hint: "It may be the same money as a payment without a code. Decide under Possible repeats." },
  { key: "unmatched", will: "No customer found yet", did: "No customer found", tone: "warning", hint: "Choose the customer under Unmatched payments." },
  { key: "small", will: "Under 1 shilling, only noted", did: "Under 1 shilling, only noted", tone: "neutral", hint: "Nothing to add to an account." },
  { key: "error", will: "Cannot be read", did: "Could not be read", tone: "danger", hint: "Nothing happens for these lines." },
];
export const outcomeOf = (k: StatementOutcome) => OUTCOMES.find((o) => o.key === k)!;
