import { SITE } from "@/config/site";

/** Beside prices and pay buttons, once the refund page applies. */
export function RefundsLink({ className }: { className?: string }) {
  if (!SITE.inForce.refunds) return null;
  return <a href={SITE.routes.refunds} target="_blank" rel="noreferrer" className={className ?? "text-xs text-primary underline-offset-4 hover:underline"}>Refunds and cancellation</a>;
}
