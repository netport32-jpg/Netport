import { useEffect } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { bootstrapSession } from "@/lib/api";
import { homePathFor, loginPathFor, useAuth } from "@/stores/auth";
import type { Role } from "@/lib/types";
import { ForcedPasswordChange } from "./ForcedPasswordChange";

function FullPageSpinner() {
  return (
    <div className="grid min-h-screen place-items-center" role="status" aria-label="Loading">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  );
}

/**
 * Starts restoring the session from the refresh cookie on app load without blocking
 * public pages; guarded routes below wait for it to settle.
 */
export function SessionGate({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    void bootstrapSession();
  }, []);
  return <>{children}</>;
}

const useSessionSettled = () => useAuth((s) => s.status === "authenticated" || s.status === "anonymous");

/**
 * Allows only the given principal. Anonymous visitors go to that principal's login page
 * (remembering where they were headed); signed-in users of another type go to their own home.
 */
export function RequireRole({ role, children }: { role: Role; children: React.ReactNode }) {
  const session = useAuth((s) => s.session);
  const settled = useSessionSettled();
  const location = useLocation();
  if (!settled) return <FullPageSpinner />;
  if (!session) return <Navigate to={loginPathFor(role)} replace state={{ from: location.pathname + location.search }} />;
  if (session.role !== role) return <Navigate to={homePathFor(session.role)} replace />;
  if (session.mustChangePassword) return <ForcedPasswordChange />;
  return <>{children}</>;
}

/** Auth screens: a signed-in user is sent to their own home instead. */
export function RedirectIfSignedIn({ children }: { children: React.ReactNode }) {
  const session = useAuth((s) => s.session);
  const settled = useSessionSettled();
  if (!settled) return <FullPageSpinner />;
  if (session) return <Navigate to={homePathFor(session.role)} replace />;
  return <>{children}</>;
}

/** Deep-link target after login, only if it belongs to the signed-in principal's area. */
export function safeRedirect(role: Role, from: string | undefined | null, landing?: string): string {
  const home = homePathFor(role);
  // Only same-app paths under the principal's own area; never "//host" or absolute URLs.
  return from && from.startsWith(home) && !from.startsWith("//") ? from : (landing ?? home);
}
