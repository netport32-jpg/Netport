import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { errorMessage, rememberTenantSlug, verifyEmail } from "@/lib/api";
import { AuthHeading } from "./shared";

export default function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [state, setState] = useState<{ status: "working" | "ok" | "error"; message?: string; slug?: string | null }>({ status: "working" });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!token) return setState({ status: "error", message: "This link is missing its token." });
    verifyEmail(token)
      .then((r) => {
        if (r.tenantSlug) rememberTenantSlug(r.tenantSlug);
        setState({ status: "ok", slug: r.tenantSlug });
      })
      .catch((err) => setState({ status: "error", message: errorMessage(err) }));
  }, [token]);

  if (state.status === "working") return <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" />;

  return (
    <section className="space-y-4">
      {state.status === "ok" ? (
        <AuthHeading
          title="Email verified"
          subtitle={state.slug ? `Your workspace "${state.slug}" is ready. Sign in to finish setting it up.` : "You can now sign in."}
        />
      ) : (
        <AuthHeading title="Verification failed" subtitle={state.message} />
      )}
      <Link to="/auth/staff" className="text-sm font-medium text-primary hover:underline">
        Go to staff sign in
      </Link>
    </section>
  );
}
