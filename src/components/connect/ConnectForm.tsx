import { CAPTCHA_FIRST, useCaptcha } from "@/components/auth/useCaptcha";
import { useEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { LocationField, type Spot } from "@/components/connect/LocationField";
import { PlanPicker } from "@/components/connect/PlanPicker";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage, isApiError, newIdempotencyKey } from "@/lib/api";
import {
  answerUnknown, checkForm, cleanPhone, connectApi, FIELD_ORDER, HELP_ME_CHOOSE, MAX_DAYS_AHEAD, nairobiDay, serverFieldErrors, tenantQuery,
  type ConnectErrors, type ConnectField, type ConnectForm as FormValues, type ConnectResult,
} from "@/lib/connect-api";
import type { Plan } from "@/lib/types";
import { cn } from "@/lib/utils";

const EMPTY: FormValues = { plan: "", fullName: "", phone: "", area: "", altPhone: "", email: "", preferredDate: "", notes: "" };
const EXTRA: ConnectField[] = ["altPhone", "email", "preferredDate", "notes"];
const SLOW_MS = 5_000;

/**
 * One key per request, kept in the tab: tapping again after a lost answer, or after the phone closed
 * the page, finds the same request instead of making a second one. Another number is another request.
 */
const KEY = "netport-connect-key";
function requestKey(about: string): string {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { about: string; key: string } | null;
    if (kept?.about === about) return kept.key;
    const key = newIdempotencyKey();
    sessionStorage.setItem(KEY, JSON.stringify({ about, key }));
    return key;
  } catch {
    return (memoryKey = memoryKey?.about === about ? memoryKey : { about, key: newIdempotencyKey() }).key;
  }
}
let memoryKey: { about: string; key: string } | null = null;
function dropKey() {
  memoryKey = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* storage blocked */
  }
}

export function ConnectForm({
  code, plans, plansLoading, ispName, onDone, onInviteRefused, onFormOff,
}: {
  /** The invite, when it is a good one. */
  code?: string;
  plans: Plan[];
  plansLoading: boolean;
  ispName: string;
  onDone: (r: ConnectResult) => void;
  onInviteRefused: () => void;
  onFormOff: () => void;
}) {
  const [f, setF] = useState(EMPTY);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [errors, setErrors] = useState<ConnectErrors>({});
  const [more, setMore] = useState(false);
  const [sending, setSending] = useState(false);
  const [slow, setSlow] = useState(false);
  const [problem, setProblem] = useState<ReactNode>(null);
  const captcha = useCaptcha("new-request");
  const busy = useRef(false);
  const form = useRef<HTMLFormElement>(null);

  // Nothing to pick from (none published, or they did not load): the team helps on the call.
  const noPlans = !plansLoading && !plans.length;

  useEffect(() => {
    if (!sending) return setSlow(false);
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, [sending]);

  const set = (k: ConnectField) => (v: string) => {
    setF((s) => ({ ...s, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
  };

  const show = (errs: ConnectErrors) => {
    setErrors(errs);
    const first = FIELD_ORDER.find((k) => errs[k]);
    if (!first) return;
    if (EXTRA.some((k) => errs[k])) setMore(true);
    // After the extra fields are drawn.
    setTimeout(() => form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus(), 0);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy.current) return;
    setProblem(null);
    const values = noPlans ? { ...f, plan: HELP_ME_CHOOSE } : f;
    const errs = checkForm(values);
    if (Object.keys(errs).length) return show(errs);
    setErrors({});
    if (captcha.missing) return setProblem(CAPTCHA_FIRST);
    busy.current = true;
    setSending(true);
    const phone = cleanPhone(f.phone)!;
    try {
      const r = await connectApi.send({
        ...(code ? { code } : {}),
        planId: values.plan === HELP_ME_CHOOSE ? null : values.plan,
        fullName: f.fullName.trim(),
        phone,
        ...(f.altPhone.trim() ? { altPhone: cleanPhone(f.altPhone)! } : {}),
        ...(f.email.trim() ? { email: f.email.trim() } : {}),
        area: f.area.trim(),
        ...(spot ?? {}),
        ...(f.preferredDate ? { preferredDate: f.preferredDate } : {}),
        ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
        idempotencyKey: requestKey(`${code ?? ""}:${phone}`),
        ...(captcha.token ? { captchaToken: captcha.token } : {}),
      });
      dropKey();
      onDone(r);
    } catch (err) {
      captcha.after(err);
      if (answerUnknown(err)) {
        setProblem("We could not confirm that your request was sent. Check your connection and tap the button again. You will not send it twice.");
        return;
      }
      if (!isApiError(err)) return;
      const fields = serverFieldErrors(err);
      if (err.code === "SELF_REFERRAL") show({ phone: "This number belongs to the person who invited you. Enter your own number." });
      else if (err.code === "INVITEE_ALREADY_CUSTOMER")
        setProblem(
          <>
            This number already has an account with {ispName}.{" "}
            <a href={`/auth/login${tenantQuery()}`} className="font-medium underline">Log in</a>, or use another number.
          </>,
        );
      else if (err.code === "REFERRAL_INVALID") onInviteRefused();
      else if (err.code === "CONNECT_FORM_OFF") onFormOff();
      else if (err.status === 429) setProblem("Too many tries from this connection. Wait a minute, then tap the button again.");
      else if (Object.keys(fields).length) show(fields);
      else setProblem(errorMessage(err));
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const field = (name: ConnectField, label: string, props: ComponentProps<typeof Input>, hint?: string) => (
    <Field name={name} label={label} error={errors[name]} hint={hint}>
      {(aria) => <Input {...props} {...aria} name={name} id={name} value={f[name]} onChange={(e) => set(name)(e.target.value)} />}
    </Field>
  );

  return (
    <form ref={form} onSubmit={(e) => void submit(e)} noValidate className="space-y-5">
      {plansLoading ? (
        <Skeleton className="h-40 w-full rounded-xl" />
      ) : noPlans ? (
        <p className="rounded-xl border border-border bg-card p-4 text-sm">The team will go through the packages with you when they call.</p>
      ) : (
        <PlanPicker plans={plans} value={f.plan} onChange={set("plan")} error={errors.plan} />
      )}

      {field("fullName", "Your name", { autoComplete: "name", autoCapitalize: "words", maxLength: 80, required: true })}
      {field("phone", "Phone number", { type: "tel", inputMode: "tel", autoComplete: "tel", placeholder: "0712 345 678", maxLength: 20, required: true }, "The team will call you on this number.")}
      {field("area", "Estate, building or landmark", { autoComplete: "address-line1", placeholder: "Kahawa West, Sunrise Court, House 4", maxLength: 120, required: true }, "Where you want the internet.")}
      <LocationField value={spot} onChange={setSpot} />

      <div className="rounded-xl border border-border bg-card">
        <button
          type="button"
          className="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl px-4 text-left text-sm font-medium"
          aria-expanded={more}
          aria-controls="more-details"
          onClick={() => setMore((v) => !v)}
        >
          Add more details (optional)
          <ChevronDown className={cn("h-5 w-5 shrink-0 text-muted-foreground", more && "rotate-180")} aria-hidden />
        </button>
        {more && (
          <div id="more-details" className="space-y-5 border-t border-border p-4">
            {field("altPhone", "Second phone number", { type: "tel", inputMode: "tel", autoComplete: "off", placeholder: "0112 345 678", maxLength: 20 }, "If we can't reach you on the first one.")}
            {field("email", "Email", { type: "email", inputMode: "email", autoComplete: "email", placeholder: "you@example.com", maxLength: 120 })}
            {field("preferredDate", "Day you would like the visit", { type: "date", min: nairobiDay(), max: nairobiDay(MAX_DAYS_AHEAD) }, "The team will confirm the day with you.")}
            <Field name="notes" label="Anything else we should know" error={errors.notes}>
              {(aria) => <Textarea {...aria} id="notes" name="notes" maxLength={500} rows={3} value={f.notes} onChange={(e) => set("notes")(e.target.value)} />}
            </Field>
          </div>
        )}
      </div>

      {captcha.widget}
      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <Button type="submit" size="xl" className="w-full" disabled={sending || plansLoading}>
          {sending && <Loader2 className="animate-spin" aria-hidden />}
          {sending ? "Sending…" : "Send my request"}
        </Button>
        <p className="text-center text-sm text-muted-foreground" role="status">
          {slow ? "Still sending. Your network is slow, please keep this page open." : ""}
        </p>
        <p className="text-sm text-muted-foreground">
          {ispName} will use these details to call you, visit you and set up your internet.
        </p>
      </div>
    </form>
  );
}

type Aria = { "aria-invalid": boolean; "aria-describedby": string | undefined };

function Field({ name, label, error, hint, children }: { name: string; label: string; error?: string; hint?: string; children: (aria: Aria) => ReactNode }) {
  const described = [error && `${name}-error`, hint && `${name}-hint`].filter(Boolean).join(" ");
  return (
    <div className="space-y-2">
      <Label htmlFor={name}>{label}</Label>
      {children({ "aria-invalid": !!error, "aria-describedby": described || undefined })}
      {error && <p id={`${name}-error`} className="text-sm text-danger">{error}</p>}
      {hint && <p id={`${name}-hint`} className="text-sm text-muted-foreground">{hint}</p>}
    </div>
  );
}
