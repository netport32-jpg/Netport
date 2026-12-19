import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function AuthHeading({ title, subtitle }: { title: string; subtitle?: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <h1 className="font-display text-3xl font-bold tracking-tight">{title}</h1>
      {subtitle && <p className="text-muted-foreground">{subtitle}</p>}
    </div>
  );
}

interface FieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  id: string;
  label: string;
  error?: string | null;
  hint?: React.ReactNode;
}

export function Field({ id, label, error, hint, ...input }: FieldProps) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm font-medium">
        {label}
      </Label>
      <Input id={id} className="h-12 text-base" aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} {...input} />
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

export function SubmitButton({ busy, children, busyLabel = "Please wait…" }: { busy: boolean; children: React.ReactNode; busyLabel?: string }) {
  return (
    <Button type="submit" size="lg" variant="hero" className="w-full" disabled={busy}>
      {busy ? (
        <>
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {busyLabel}
        </>
      ) : (
        children
      )}
    </Button>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      {message}
    </p>
  );
}

/** Staff passwords: same rule as the server (zPassword): 10–128 chars with letters and numbers. */
export function passwordProblem(p: string): string | null {
  if (p.length < 10) return "Use at least 10 characters.";
  if (p.length > 128) return "Use at most 128 characters.";
  if (!/[a-zA-Z]/.test(p) || !/\d/.test(p)) return "Include letters and numbers.";
  return null;
}

/** Field-level messages from a VALIDATION_FAILED error body (`details: { field: [msg] }` or zod issues). */
export function fieldErrors(details: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(details)) {
    for (const d of details as { path?: string | (string | number)[]; message?: string }[]) {
      const k = Array.isArray(d.path) ? d.path.join(".") : d.path;
      if (k && d.message && !out[k]) out[k] = d.message;
    }
  } else if (details && typeof details === "object") {
    for (const [k, v] of Object.entries(details as Record<string, unknown>)) {
      const msg = Array.isArray(v) ? v[0] : v;
      if (typeof msg === "string") out[k] = msg;
    }
  }
  return out;
}
