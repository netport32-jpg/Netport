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

/** Shortest passwords, as on the server (auth/password-rules.ts). Staff with two-step sign-in may use 12. */
export const CUSTOMER_MIN = 10;
export const STAFF_MIN = 15;
export const STAFF_MIN_TWO_STEP = 12;
export const CUSTOMER_PASSWORD_HINT = "At least 10 characters, with letters and numbers. Or 15 or more, such as three or four plain words.";
export const STAFF_PASSWORD_HINT = "At least 15 characters. Three or four plain words work well.";

/** The server also refuses passwords known from data leaks. */
export function passwordProblem(p: string, min = CUSTOMER_MIN): string | null {
  if (p.length < min) return `Use at least ${min} characters.`;
  if (p.length > 128) return "Use at most 128 characters.";
  if (p.length < 15 && (!/[a-zA-Z]/.test(p) || !/\d/.test(p))) return "Include letters and numbers, or use at least 15 characters.";
  return null;
}

/** After a few wrong tries. The same for everybody, so it does not tell whether the account exists. */
export const TRIES_BEFORE_HELP = 3;
export function WrongTriesHelp({ tries }: { tries: number }) {
  if (tries < TRIES_BEFORE_HELP) return null;
  return (
    <p role="status" className="rounded-lg border bg-muted/40 p-3 text-sm">
      After 5 wrong tries we stop accepting passwords from you for up to 15 minutes, even the right one. Not sure? Use "Forgot password?" below to get in now.
    </p>
  );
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
