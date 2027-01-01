import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { GoogleMark } from "@/components/auth/GoogleButton";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage, forgotPassword } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { googleApi } from "@/lib/google";
import { useAuth } from "@/stores/auth";

/** ISP staff: connect one Google account as another way to sign in, or take it away again. */
export function GoogleAccountCard() {
  const qc = useQueryClient();
  const session = useAuth((s) => s.session);
  const account = useQuery({ queryKey: ["security", "google"], queryFn: googleApi.account });
  const [asking, setAsking] = useState<"connect" | "disconnect" | null>(null);
  const [password, setPassword] = useState("");
  const a = account.data;
  const close = () => {
    setAsking(null);
    setPassword("");
  };

  const act = useMutation({
    mutationFn: async (what: "connect" | "disconnect") => {
      if (what === "connect") return googleApi.connect(password || undefined); // leaves this page
      qc.setQueryData(["security", "google"], await googleApi.disconnect(password || undefined));
      toast.success("Google account disconnected");
      close();
    },
  });
  const sendLink = useMutation({
    mutationFn: () => forgotPassword(session!.user.email, "staff", session!.tenant?.slug),
    onSuccess: () => toast.success("Check your email for a link to set a password"),
    onError: (e) => toast.error(errorMessage(e)),
  });
  // With two-step sign-in on, the server asks for that instead of the password.
  const start = (what: "connect" | "disconnect") => {
    act.reset();
    if (session?.security?.mfaEnrolled) act.mutate(what, { onError: (e) => toast.error(errorMessage(e)) });
    else setAsking(what);
  };

  // Off on this server: nothing to show, unless there is something to disconnect.
  if (!a || (!a.enabled && !a.connected)) return null;
  return (
    <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs" aria-labelledby="google-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="google-title" className="flex items-center gap-2 text-base font-semibold">
            <GoogleMark /> Google
          </h2>
          <p className="break-words text-sm text-muted-foreground">
            {a.connected ? (
              <>
                You can sign in with <span className="font-medium text-foreground">{a.connected.email}</span>. Connected {formatDate(a.connected.connectedAt)}.
              </>
            ) : (
              "Connect your Google account to sign in without typing your password."
            )}
          </p>
        </div>
        {(!a.connected || a.hasPassword) && (
          <Button variant="outline" disabled={act.isPending} onClick={() => start(a.connected ? "disconnect" : "connect")}>
            {act.isPending && !asking && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
            {a.connected ? "Disconnect" : "Connect Google"}
          </Button>
        )}
      </div>
      {a.connected && !a.hasPassword && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <p className="text-sm text-muted-foreground">Google is your only way to sign in. Set a password before you disconnect it.</p>
          <Button variant="outline" size="sm" disabled={sendLink.isPending} onClick={() => sendLink.mutate()}>
            Email me a link to set a password
          </Button>
        </div>
      )}
      <Dialog open={!!asking} onOpenChange={(v) => !v && !act.isPending && close()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{asking === "disconnect" ? "Disconnect Google" : "Connect Google"}</DialogTitle>
            <DialogDescription>Enter your password so we know it's you.</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (asking && password && !act.isPending) act.mutate(asking);
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="google-pw">Password</Label>
              <Input id="google-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
            </div>
            {act.error && (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(act.error)}
              </p>
            )}
            <Button type="submit" className="w-full" disabled={!password || act.isPending}>
              {act.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
              {asking === "disconnect" ? "Disconnect" : "Continue to Google"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
