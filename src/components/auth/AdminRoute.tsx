import { RequireRole } from "./guards";

/** ISP staff console (/admin). Individual pages add PermissionRoute checks. */
export function AdminRoute({ children }: { children: React.ReactNode }) {
  return <RequireRole role="staff">{children}</RequireRole>;
}
