import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { CheckCircle2, MailCheck } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { checkSlug, errorMessage, isApiError, signupIsp } from "@/lib/api";
import { isTenantSurface } from "@/lib/tenant-host";
import { SITE } from "@/config/site";
import { TRIAL } from "@/config/pricing";
import { useCaptcha } from "@/components/auth/useCaptcha";
import { AuthHeading, Field, FormError, SubmitButton, fieldErrors, passwordProblem } from "./shared";

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);

/** ISP self-signup: creates a trial workspace; the owner verifies their email, then signs in. */
export default function SignupPage() {
  const onTenantHost = isTenantSurface();
  const [form, setForm] = useState({ companyName: "", slug: "", ownerName: "", ownerEmail: "", ownerPhone: "", password: "" });
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugState, setSlugState] = useState<{ available: boolean; reason?: string } | null>(null);
  const [terms, setTerms] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const captcha = useCaptcha();
  const [done, setDone] = useState<{ slug: string; email: string } | null>(null);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setForm((f) => ({ ...f, [k]: v, ...(k === "companyName" && !slugTouched ? { slug: slugify(v) } : {}) }));
  };

  // Signup lives on the NetPort marketing domain only — not on ISP branded hosts.
  useEffect(() => {
    if (!onTenantHost) return;
    const apex = (import.meta.env.VITE_TENANT_BASE_DOMAIN as string | undefined)?.trim();
    // In ?tenant= mode the apex is this very host: redirecting would reload forever.
    if (apex && window.location.hostname.toLowerCase() !== apex.toLowerCase()) window.location.replace(`https://${apex}${SITE.routes.signup}`);
  }, [onTenantHost]);

  useEffect(() => {
    if (onTenantHost || form.slug.length < 3) return setSlugState(null);
    const t = setTimeout(() => {
      checkSlug(form.slug)
        .then((r) => setSlugState({ available: r.available, reason: r.reason }))
        .catch(() => setSlugState(null));
    }, 350);
    return () => clearTimeout(t);
  }, [form.slug, onTenantHost]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const pw = passwordProblem(form.password);
    if (pw) return setErrors({ password: pw });
    if (!terms) return setError("Please accept the terms to continue.");
    if (captcha.missing) return setError("Complete the check below and try again.");
    setBusy(true);
    setErrors({});
    try {
      const res = await signupIsp({ ...form, slug: form.slug.trim(), acceptTerms: true, captchaToken: captcha.token });
      setDone({ slug: res.slug, email: form.ownerEmail });
    } catch (err) {
      if (isApiError(err) && err.code === "VALIDATION_FAILED") setErrors(fieldErrors(err.details));
      setError(errorMessage(err));
      captcha.reset();
    } finally {
      setBusy(false);
    }
  };

  if (onTenantHost) {
    return <Navigate to="/auth/login" replace />;
  }

  if (done) {
    return (
      <section className="space-y-6 text-center">
        <MailCheck className="mx-auto h-12 w-12 text-primary" />
        <AuthHeading title="One last step: check your email" subtitle={`We sent a link to ${done.email}. Open it to switch on your ${TRIAL.days}-day trial.`} />
        <p className="text-sm text-muted-foreground">
          After that, log in with this email and your password. Your short name is{" "}
          <span className="font-mono font-semibold text-foreground">{done.slug}</span>.
        </p>
        <p className="text-sm text-muted-foreground">Nothing after a few minutes? Check your spam folder, or log in and ask for a new link.</p>
        <Link to={SITE.routes.login} className="text-sm font-medium text-primary">
          Go to log in
        </Link>
      </section>
    );
  }

  return (
    <section className="space-y-8">
      <AuthHeading title={`Start your ${TRIAL.days}-day free trial`} subtitle="Every feature, as many customers as you have. No card needed." />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <p className="pt-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Your ISP</p>
        <Field id="companyName" label="ISP name" placeholder="e.g. Baraka Fibre" value={form.companyName} onChange={set("companyName")} error={errors.companyName} />
        <Field
          id="slug"
          label="Short name"
          value={form.slug}
          autoCapitalize="none"
          onChange={(e) => {
            setSlugTouched(true);
            setForm((f) => ({ ...f, slug: slugify(e.target.value) }));
          }}
          error={errors.slug ?? (slugState && !slugState.available ? slugState.reason ?? "That ID is taken" : null)}
          hint={
            slugState?.available ? (
              <span className="inline-flex items-center gap-1 text-success">
                <CheckCircle2 className="h-3 w-3" /> Available
              </span>
            ) : (
              "Your customers' web address starts with this. It stays fixed after you sign up, so keep it short."
            )
          }
        />
        <p className="pt-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">You</p>
        <Field id="ownerName" label="Your name" autoComplete="name" value={form.ownerName} onChange={set("ownerName")} error={errors.ownerName} />
        <Field id="ownerEmail" label="Work email" hint="We'll send a link here to confirm it's you." type="email" autoComplete="email" value={form.ownerEmail} onChange={set("ownerEmail")} error={errors.ownerEmail} />
        <Field id="ownerPhone" label="Mobile number" inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" value={form.ownerPhone} onChange={set("ownerPhone")} error={errors.ownerPhone} />
        <Field
          id="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          value={form.password}
          onChange={set("password")}
          error={errors.password}
          hint="At least 10 characters, with letters and numbers."
        />
        <div className="flex items-start gap-2">
          <Checkbox id="terms" checked={terms} onCheckedChange={(v) => setTerms(v === true)} />
          <Label htmlFor="terms" className="text-sm font-normal leading-snug text-muted-foreground">
            I agree to the{" "}
            <Link to="/legal/terms" target="_blank" className="text-primary hover:underline">
              Terms
            </Link>{" "}
            and{" "}
            <Link to="/legal/privacy" target="_blank" className="text-primary hover:underline">
              Privacy Policy
            </Link>
            .
          </Label>
        </div>
        {captcha.widget}
        <FormError message={error} />
        <SubmitButton busy={busy} busyLabel="Setting up your account…">
          Start my free trial
        </SubmitButton>
        <p className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>✓ No card</span>
          <span>✓ No customer limit</span>
          <span>✓ Cancel any time</span>
        </p>
      </form>
      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link to={SITE.routes.login} className="font-medium text-primary">
          Log in
        </Link>
      </p>
    </section>
  );
}
