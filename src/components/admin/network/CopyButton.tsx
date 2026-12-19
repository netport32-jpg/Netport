import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";

/** Copies text to the clipboard with a short "Copied" confirmation. */
export function CopyButton({ text, label = "Copy", disabled, variant = "default" }: { text: string; label?: string; disabled?: boolean; variant?: "default" | "outline" | "ghost" }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: "Copy failed", description: "Select the text and copy it manually.", variant: "destructive" });
    }
  };
  return (
    <Button size="sm" variant={variant} className="h-7" onClick={copy} disabled={disabled}>
      {copied ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
      {copied ? "Copied" : label}
    </Button>
  );
}

/** A command or script the ISP pastes into the router terminal. */
export function CodeBlock({ title, text, actions, dim }: { title: React.ReactNode; text: string; actions?: React.ReactNode; dim?: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-surface-sunken">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs text-muted-foreground">
        <span>{title}</span>
        <div className="flex gap-1">
          {actions}
          <CopyButton text={text} disabled={dim} />
        </div>
      </div>
      <pre className={`max-h-72 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs leading-relaxed ${dim ? "opacity-50" : ""}`}>{text}</pre>
    </div>
  );
}
