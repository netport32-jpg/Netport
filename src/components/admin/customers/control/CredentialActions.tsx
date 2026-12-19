import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Copy, Eye, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { controlApi } from "@/lib/control-api";
import { errorMessage } from "@/lib/api";

/** How long a revealed password stays on screen. */
const REVEAL_SECONDS = 30;

/**
 * PPPoE/hotspot secret handling (MASTER_PLAN §23): showing it needs a reason and a recent second
 * step (prompted automatically) and is logged; changing can generate or set one and end live sessions.
 */
export function CredentialActions({ accountId, username, canReveal, canChange }: { accountId: string; username: string; canReveal: boolean; canChange: boolean }) {
  const [open, setOpen] = useState<"reveal" | "change" | null>(null);
  return (
    <>
      {canReveal && (
        <Button size="sm" variant="ghost" onClick={() => setOpen("reveal")} aria-label={`Show password for ${username}`}>
          <Eye className="mr-1 h-3.5 w-3.5" /> Show
        </Button>
      )}
      {canChange && (
        <Button size="sm" variant="ghost" onClick={() => setOpen("change")} aria-label={`Change password for ${username}`}>
          <RefreshCw className="mr-1 h-3.5 w-3.5" /> Change
        </Button>
      )}
      {open === "reveal" && <RevealDialog accountId={accountId} username={username} onClose={() => setOpen(null)} />}
      {open === "change" && <ChangeDialog accountId={accountId} username={username} onClose={() => setOpen(null)} />}
    </>
  );
}

function SecretBox({ value }: { value: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3">
      <code className="flex-1 select-all break-all font-mono text-lg">{value}</code>
      <Button size="icon" variant="ghost" aria-label="Copy password" onClick={() => void navigator.clipboard?.writeText(value).then(() => toast.success("Copied"))}>
        <Copy className="h-4 w-4" />
      </Button>
    </div>
  );
}

function RevealDialog({ accountId, username, onClose }: { accountId: string; username: string; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [left, setLeft] = useState(REVEAL_SECONDS);
  const reveal = useMutation({ mutationFn: () => controlApi.reveal(accountId, reason.trim()), onError: (e) => toast.error(errorMessage(e)) });
  const shown = reveal.data?.password;
  useEffect(() => {
    if (!shown) return;
    if (left <= 0) return onClose();
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [shown, left, onClose]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Password for {username}</DialogTitle>
          <DialogDescription>Showing a password is recorded in the audit log with your name and reason.</DialogDescription>
        </DialogHeader>
        {shown ? (
          <div className="space-y-3">
            <SecretBox value={shown} />
            <p className="text-xs text-muted-foreground">Hides in {left}s.</p>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim().length >= 5) reveal.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="reveal-reason">Why do you need it?</Label>
              <Input id="reveal-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Setting up their new router on site" maxLength={200} autoFocus />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={reason.trim().length < 5 || reveal.isPending}>
                {reveal.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Show password
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ChangeDialog({ accountId, username, onClose }: { accountId: string; username: string; onClose: () => void }) {
  const [mode, setMode] = useState<"generate" | "custom">("generate");
  const [password, setPassword] = useState("");
  const [disconnect, setDisconnect] = useState(true);
  const change = useMutation({
    mutationFn: () => controlApi.setCredential(accountId, { ...(mode === "custom" ? { password } : {}), disconnect }),
    onSuccess: (r) => {
      toast.success("Password changed", { description: r.sessionsEnded ? `${r.sessionsEnded} live session${r.sessionsEnded === 1 ? "" : "s"} ended.` : undefined });
      if (!r.generatedPassword) onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const generated = change.data?.generatedPassword;
  const customOk = /^\S{4,64}$/.test(password);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Change password for {username}</DialogTitle>
          <DialogDescription>Their router needs the new password to reconnect.</DialogDescription>
        </DialogHeader>
        {generated ? (
          <div className="space-y-3">
            <p className="text-sm">New password (shown once):</p>
            <SecretBox value={generated} />
            <Button className="w-full" onClick={onClose}>
              Done
            </Button>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (mode === "generate" || customOk) change.mutate();
            }}
          >
            <ToggleGroup type="single" value={mode} onValueChange={(v) => v && setMode(v as typeof mode)} className="justify-start">
              <ToggleGroupItem value="generate">Generate one</ToggleGroupItem>
              <ToggleGroupItem value="custom">Set my own</ToggleGroupItem>
            </ToggleGroup>
            {mode === "custom" && (
              <div className="space-y-1.5">
                <Label htmlFor="new-secret">New password</Label>
                <Input id="new-secret" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono" />
                <p className="text-xs text-muted-foreground">4–64 characters, no spaces.</p>
              </div>
            )}
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={disconnect} onCheckedChange={(v) => setDisconnect(v === true)} />
              End their live session now
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={change.isPending || (mode === "custom" && !customOk)}>
                {change.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Change password
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
