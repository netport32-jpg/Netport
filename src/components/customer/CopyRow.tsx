import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { copyText } from "@/components/customer/helpers";

interface Props {
  label: string;
  value: string;
  mono?: boolean;
  className?: string;
}

/** Label + value with a 44px copy button — used for Paybill / account / bank details. */
export function CopyRow({ label, value, mono = true, className }: Props) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await copyText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className={cn("flex items-center justify-between gap-3 py-1.5", className)}>
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={cn("mt-0.5 text-base font-semibold break-all", mono && "font-mono num text-sm")}>{value}</p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="lg"
        className="h-11 shrink-0 px-3"
        onClick={onCopy}
        aria-label={`Copy ${label}`}
      >
        {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
        <span className="ml-1.5 text-sm">{copied ? "Copied" : "Copy"}</span>
      </Button>
    </div>
  );
}
