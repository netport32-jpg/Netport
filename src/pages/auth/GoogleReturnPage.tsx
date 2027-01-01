import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { safeRedirect } from "@/components/auth/guards";
import { SignInSteps } from "@/components/auth/SignInSteps";
import { Button } from "@/components/ui/button";
import { errorMessage, rememberTenantSlug } from "@/lib/api";
import { googleApi } from "@/lib/google";
import { isSignInStep, type Session, type SignInStep } from "@/lib/types";
import { landingFor, useAuth } from "@/stores/auth";
import { AuthHeading } from "./shared";

const WRONG: Record<string, string> = {
  cancelled: "You closed the Google page before finishing. Nothing was changed.",
  expired: "That took too long, or the page was opened in another browser. Please try again.",
  off: "Google sign-in is turned off. Use your email and password.",
  failed: "Google could not confirm your account. Please try again, or use your email and password.",
};

/** Where the server sends people back after Google, with a one-time code after the #. */
export default function GoogleReturnPage() {
  const navigate = useNavigate();
  const login = useAuth((s) => s.login);
  const settled = useAuth((s) => s.status === "authenticated" || s.status === "anonymous");
  const [trip] = useState(() => ({ result: new URLSearchParams(window.location.hash.slice(1)), started: googleApi.started() }));
  const { result, started } = trip;
  const [next, setNext] = useState<SignInStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begun = useRef(false);
  const back = started?.purpose === "connect" ? "/admin/security" : (started?.back ?? "/auth/staff");

  const finish = (session: Session) => {
    if (session.tenant) rememberTenantSlug(session.tenant.slug);
    login(session);
    navigate(safeRedirect(session.role, started?.from, landingFor(session)), { replace: true });
  };

  useEffect(() => {
    // Wait for a session being restored: its answer must not replace the new one.
    if (!settled || begun.current) return;
    begun.current = true;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    const code = result.get("code");
    if (!code || !started) return setError(WRONG[result.get("error") ?? "expired"] ?? WRONG.failed);
    void (async () => {
      try {
        if (started.purpose === "connect") {
          await googleApi.finishConnect(code, started.secret);
          toast.success("Google account connected");
          return navigate(back, { replace: true });
        }
        const r = await googleApi.finish(code, started.secret);
        if (isSignInStep(r)) setNext(r);
        else finish(r);
      } catch (e) {
        setError(errorMessage(e));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the session has settled
  }, [settled]);

  if (next) return <SignInSteps initial={next} onSession={finish} onRestart={() => navigate("/auth/staff", { replace: true })} />;
  if (!error) {
    return (
      <div role="status" className="space-y-3 text-center text-sm text-muted-foreground">
        <Loader2 className="mx-auto h-6 w-6 animate-spin" aria-hidden />
        <p>Finishing with Google…</p>
      </div>
    );
  }
  return (
    <section className="space-y-6">
      <div role="alert">
        <AuthHeading title={started?.purpose === "connect" ? "Google was not connected" : "Google sign-in didn't work"} subtitle={error} />
      </div>
      <Button asChild size="lg" className="w-full">
        <Link to={back} replace>
          Go back
        </Link>
      </Button>
    </section>
  );
}
