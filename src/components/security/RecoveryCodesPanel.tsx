import { useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { downloadText } from "@/lib/api";

/** One-time display of recovery codes; the user must confirm they kept them before moving on. */
export function RecoveryCodesPanel({ codes, onDone, doneLabel = "Continue" }: { codes: string[]; onDone: () => void; doneLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = codes.join("\n");
  const copy = async () => {
    await navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="space-y-4">
      <div className="rounded-lg border bg-muted/40 p-4">
        <p className="mb-3 text-sm text-muted-foreground">
          If you lose your phone or passkey, each of these codes signs you in once. Keep them somewhere safe, away from your phone. This is the only time they're shown.
        </p>
        <ol className="grid grid-cols-2 gap-x-6 gap-y-1.5 font-mono text-sm" aria-label="Recovery codes">
          {codes.map((c) => (
            <li key={c} className="tabular-nums">
              {c}
            </li>
          ))}
        </ol>
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={copy}>
          {copied ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => downloadText("netport-recovery-codes.txt", text + "\n", "text/plain;charset=utf-8")}>
          <Download className="mr-2 h-4 w-4" /> Download
        </Button>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <Checkbox checked={saved} onCheckedChange={(v) => setSaved(v === true)} className="mt-0.5" />
        I've saved these codes somewhere safe
      </label>
      <Button type="button" className="w-full" disabled={!saved} onClick={onDone}>
        {doneLabel}
      </Button>
    </div>
  );
}
