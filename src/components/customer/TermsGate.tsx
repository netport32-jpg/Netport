import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LegalText } from "@/components/shared/LegalText";
import { useBranding } from "@/hooks/use-branding";
import { errorMessage, logout } from "@/lib/api";
import { legalApi } from "@/lib/legal-api";
import { useNavigate } from "react-router-dom";

/**
 * When the ISP requires it, the subscriber reads and accepts the current terms before using the app.
 * Asks the server only when the ISP's public profile says acceptance is on, so most ISPs pay nothing.
 */
export function TermsGate() {
  const { legal, branding, tenant } = useBranding();
  const navigate = useNavigate();
  const signOut = () => void logout().finally(() => navigate("/auth/login", { replace: true }));
  const qc = useQueryClient();
  const [tab, setTab] = useState<"terms" | "privacy">("terms");
  const status = useQuery({ queryKey: ["me", "terms"], queryFn: legalApi.myStatus, enabled: !!legal?.requireAcceptance, staleTime: 10 * 60_000 });
  const accept = useMutation({
    mutationFn: (v: number) => legalApi.accept(v),
    onSuccess: (s) => qc.setQueryData(["me", "terms"], s),
    onError: () => void qc.invalidateQueries({ queryKey: ["me", "terms"] }),
  });
  const s = status.data;
  if (!s?.mustAccept) return null;
  const isp = branding?.appName || tenant?.name || "your provider";
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="terms-gate-title" className="fixed inset-0 z-[100] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-t-2xl bg-background shadow-xl sm:rounded-2xl">
        <header className="border-b border-border p-5">
          <h2 id="terms-gate-title" className="text-lg font-semibold">
            {s.acceptedVersion > 0 ? `${isp} has updated its terms` : `${isp}'s terms of service`}
          </h2>
          <p className="text-sm text-muted-foreground">Please read and accept them to keep using the app.</p>
          {s.privacy && (
            <div role="tablist" className="mt-3 inline-flex rounded-lg border border-border p-0.5 text-sm">
              {(["terms", "privacy"] as const).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-md px-3 py-1 ${tab === t ? "bg-primary text-primary-foreground" : ""}`}>
                  {t === "terms" ? "Terms" : "Privacy"}
                </button>
              ))}
            </div>
          )}
        </header>
        <div className="flex-1 overflow-y-auto p-5" tabIndex={0}>
          <LegalText text={tab === "terms" ? s.terms : s.privacy} />
        </div>
        <footer className="space-y-2 border-t border-border p-4">
          {accept.error && <p className="text-sm text-danger">{errorMessage(accept.error)}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" onClick={() => signOut()}>Not now, sign out</Button>
            <Button onClick={() => accept.mutate(s.version)} disabled={accept.isPending}>
              {accept.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}I accept
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
