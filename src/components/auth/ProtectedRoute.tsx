import { RequireRole } from "./guards";

/** Subscriber portal (/app). */
export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  return <RequireRole role="subscriber">{children}</RequireRole>;
}
