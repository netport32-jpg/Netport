import { Fragment, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useLocation } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { bootstrapSession, restoreSession } from "@/lib/api";
import { homePathFor, loginPathFor, personOf, useAuth } from "@/stores/auth";
import type { Role } from "@/lib/types";
import { ForcedPasswordChange } from "./ForcedPasswordChange";

function FullPageSpinner() {
  const unreachable = useAuth((s) => s.status === "unreachable");
  if (unreachable) {
    return (
      <div className="grid min-h-screen place-items-center px-4" role="status">
        <div className="max-w-sm space-y-3 text-center">
          <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" aria-hidden />
          <p className="font-semibold">Can't reach the server</p>
          <p className="text-sm text-muted-foreground">You are still signed in if you were before. We keep trying.</p>
          <Button variant="outline" onClick={() => void restoreSession()}>Try now</Button>
        </div>
      </div>
    );
  }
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
  const qc = useQueryClient();
  const person = useRef(personOf(useAuth.getState().session));
  const [visit, setVisit] = useState(0);
  useEffect(
    () =>
      // Runs before anything is drawn for the new session: nothing loaded for one person stays for the next.
      useAuth.subscribe(({ session }) => {
        const next = personOf(session);
        if (next === person.current) return;
        const left = person.current !== null;
        person.current = next;
        if (!left) return;
        qc.clear();
        // Pages also keep what they loaded and what was typed: start them again.
        setVisit((v) => v + 1);
      }),
    [qc],
  );
  useEffect(() => {
    void bootstrapSession();
  }, []);
  const signOutPending = useAuth((s) => s.signOutPending);
  useEffect(() => {
    if (!signOutPending) return;
    const id = toast.warning("You're signed out on this device", {
      description: "We couldn't reach the server to finish. It will finish by itself when you're back online.",
      duration: Infinity,
    });
    return () => void toast.dismiss(id);
  }, [signOutPending]);
  return <Fragment key={visit}>{children}</Fragment>;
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
