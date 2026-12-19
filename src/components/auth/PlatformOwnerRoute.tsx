import { RequireRole } from "./guards";

/** NetPort platform-owner console (/platform). */
export function PlatformOwnerRoute({ children }: { children: React.ReactNode }) {
  return <RequireRole role="platform_owner">{children}</RequireRole>;
}
