import { useCallback, useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { setStepUpHandler } from "@/lib/api";
import { securityApi } from "@/lib/security";
import type { MfaMethod } from "@/lib/types";
import { useAuth } from "@/stores/auth";
import { ProofForm } from "./ProofForm";

type Options = Awaited<ReturnType<typeof securityApi.stepUpOptions>>;

/**
 * Mounted once. When a sensitive action answers STEP_UP_REQUIRED, asks for the second factor
 * and lets the original request retry; cancelling rejects the action with the original error.
 */
export function StepUpDialog() {
  const role = useAuth((s) => s.session?.role);
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState<Options | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const finish = useCallback((ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOpen(false);
    setOpts(null);
  }, []);

  useEffect(() => {
    if (role !== "staff" && role !== "platform_owner") return;
    setStepUpHandler(async () => {
      const o = await securityApi.stepUpOptions().catch(() => null);
      if (!o) return false;
      setOpts(o);
      setOpen(true);
      return new Promise<boolean>((resolve) => (resolver.current = resolve));
    });
    return () => setStepUpHandler(null);
  }, [role]);

  const settingsPath = role === "platform_owner" ? "/platform/account" : "/admin/security";
  return (
    <Dialog open={open} onOpenChange={(o) => !o && finish(false)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-primary">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <DialogTitle>Confirm it's you</DialogTitle>
          <DialogDescription>This action is protected. Confirm with your second step; you won't be asked again for five minutes.</DialogDescription>
        </DialogHeader>
        {opts && !opts.enrolled ? (
          <div className="space-y-4 text-sm">
            <p>You need two-step sign-in turned on before you can do this.</p>
            <Button asChild className="w-full" onClick={() => finish(false)}>
              <Link to={settingsPath}>Set up two-step sign-in</Link>
            </Button>
          </div>
        ) : opts ? (
          <ProofForm
            methods={opts.methods as MfaMethod[]}
            passkey={opts.passkey ? async () => (await securityApi.stepUpOptions()).passkey : null}
            submitLabel="Confirm"
            onProof={async (proof) => {
              await securityApi.stepUp(proof);
              finish(true);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
