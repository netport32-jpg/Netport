import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useMutation } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Gift, Loader2, Wifi, ShieldCheck, Sparkles, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { attributeReferral, lookupReferral } from "@/lib/portal-api";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { useAuth } from "@/stores/auth";
import heroBg from "@/assets/hero-bg.jpg";

/**
 * Public referral landing page. Captures attribution before sign-in.
 * URL: /join/:code
 */
export default function ReferralLandingPage() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const session = useAuth((s) => s.session);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");

  const { data, isLoading } = useQuery({
    queryKey: ["ref-by-code", code],
    queryFn: () => lookupReferral(code),
    enabled: !!code,
  });

  // If the user is already signed in, redirect them — they can't redeem
  // a referral as themselves.
  useEffect(() => {
    if (session) navigate("/app", { replace: true });
  }, [session, navigate]);

  const claim = useMutation({
    mutationFn: (input: { phone?: string; email?: string }) =>
      attributeReferral({
        code,
        phone: input.phone,
        email: input.email,
      }),
    onSuccess: (r) => {
      if (!r.ok) {
        toast({
          title: "Couldn't claim",
          description: "error" in r ? r.error : "Something went wrong",
          variant: "destructive",
        });
        return;
      }
      toast({
        title: "You're in!",
        description: "We've reserved your bonus. Continue to sign in to activate it.",
      });
      navigate("/auth/login", { state: { from: "/app" } });
    },
    onError: (e) =>
      toast({ title: "Couldn't claim", description: errorMessage(e), variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background p-6">
        <Skeleton className="h-screen w-full rounded-2xl" />
      </div>
    );
  }

  if (!data || !data.valid) {
    return (
      <div className="grid min-h-screen place-items-center bg-background p-6">
        <div className="max-w-md space-y-3 rounded-2xl border border-border/60 bg-card p-8 text-center">
          <h1 className="font-display text-2xl font-bold">Invalid invite link</h1>
          <p className="text-sm text-muted-foreground">
            That referral code doesn't exist or has expired. Check the link and try again.
          </p>
          <Button asChild variant="hero" className="mt-4">
            <Link to="/">Go home</Link>
          </Button>
        </div>
      </div>
    );
  }

  const rewardCopy = data.rewardDescription?.trim() || "a welcome";
  const referrerName = data.referrerFirstName?.trim() || "A friend";

  return (
    <div className="min-h-screen bg-background lg:grid lg:grid-cols-2">
      {/* Visual side */}
      <aside className="relative hidden overflow-hidden lg:block">
        <img src={heroBg} alt="" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-hero opacity-90" />
        <div className="relative z-10 flex h-full flex-col justify-between p-12 text-primary-foreground">
          <BrandLogo variant="light" />
          <div className="max-w-md space-y-5">
            <span className="inline-flex items-center gap-2 rounded-full bg-primary-foreground/15 px-3 py-1 text-xs font-bold uppercase tracking-wider backdrop-blur">
              <Gift className="h-3.5 w-3.5" /> Friend invite
            </span>
            <h1 className="font-display text-4xl font-bold leading-tight">
              {referrerName.split(" ")[0]} thinks you'd love NetPort.
            </h1>
            <p className="text-base text-primary-foreground/85">
              Sign up using their code and you both get <strong>{rewardCopy}</strong> when you activate your first plan.
            </p>
            <ul className="space-y-2 text-sm text-primary-foreground/80">
              <li className="flex items-center gap-2"><Wifi className="h-4 w-4 text-primary-glow" /> Fast, reliable fibre & wireless internet</li>
              <li className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-primary-glow" /> Same-day installation in most areas</li>
              <li className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary-glow" /> No long-term contracts, M-Pesa friendly</li>
            </ul>
          </div>
        </div>
      </aside>

      {/* Form side */}
      <main className="flex min-h-screen flex-col px-5 py-8 sm:px-8 lg:px-12">
        <header className="flex items-center justify-between lg:hidden">
          <BrandLogo />
          <Link to="/" className="text-sm text-muted-foreground hover:text-foreground">Skip</Link>
        </header>

        <div className="flex flex-1 items-center justify-center">
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="w-full max-w-md space-y-6"
          >
            <div className="space-y-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-primary">
                <Gift className="h-3 w-3" /> Referral
              </span>
              <h2 className="font-display text-3xl font-bold tracking-tight">
                Claim your <span className="text-primary">{rewardCopy}</span> bonus
              </h2>
              <p className="text-muted-foreground">
                Invited by <strong className="text-foreground">{referrerName}</strong>. Code{" "}
                <span className="font-mono font-bold">{code}</span>
              </p>
            </div>

              <form
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  const cleanPhone = phone.replace(/\s|-/g, "").trim();
                  const cleanEmail = email.trim();
                  if (!cleanPhone && !cleanEmail) {
                    toast({ title: "Add a phone or email", description: "We need one to send your activation code.", variant: "destructive" });
                    return;
                  }
                  if (cleanPhone && !/^(?:\+?254|0)[17]\d{8}$/.test(cleanPhone)) {
                    toast({ title: "Check your phone number", description: "Use a valid Kenyan number, e.g. 0712 345 678.", variant: "destructive" });
                    return;
                  }
                  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
                    toast({ title: "Check your email", description: "That email address doesn't look right.", variant: "destructive" });
                    return;
                  }
                  setPhone(cleanPhone);
                  setEmail(cleanEmail);
                  claim.mutate({
                    phone: cleanPhone || undefined,
                    email: cleanEmail || undefined,
                  });
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="phone">Your phone number</Label>
                  <Input
                    id="phone"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="0712 345 678"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    maxLength={20}
                  />
                  <p className="text-[11px] text-muted-foreground">We'll text your activation code here.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="email">Email <span className="text-xs font-normal text-muted-foreground">(optional)</span></Label>
                  <Input
                    id="email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    maxLength={120}
                  />
                </div>

                <div className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">
                  <p>
                    By continuing you agree to our terms. Your bonus unlocks once you activate
                    your first plan.
                  </p>
                </div>

                <Button type="submit" size="lg" variant="hero" className="w-full" disabled={claim.isPending}>
                  {claim.isPending ? (
                    <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Reserving your bonus…</>
                  ) : (
                    <>Claim my {rewardCopy} <ArrowRight className="ml-1 h-4 w-4" /></>
                  )}
                </Button>

                <p className="text-center text-xs text-muted-foreground">
                  Already a customer?{" "}
                  <Link to="/auth/login" className="font-medium text-primary hover:underline">
                    Sign in instead
                  </Link>
                </p>
              </form>
          </motion.div>
        </div>

        <footer className="mt-8 text-center text-xs text-muted-foreground">
          © {new Date().getFullYear()} NetPort. Customer self-service portal.
        </footer>
      </main>
    </div>
  );
}
