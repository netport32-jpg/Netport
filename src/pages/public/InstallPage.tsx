import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PoweredByNetPort } from "@/components/shared/PoweredByNetPort";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Download, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useBranding } from "@/hooks/use-branding";
import { embedConfigUrl } from "@/lib/public-urls";
import { phoneKind, runningAsApp, useInstallPrompt } from "@/lib/install-prompt";

const STEPS = {
  ios: ["Open this page in Safari.", "Tap the Share button (a square with an arrow pointing up).", "Choose “Add to Home Screen”, then tap Add."],
  android: ["Open this page in Chrome.", "Tap the three dots at the top right.", "Choose “Install app” or “Add to Home screen”."],
  other: ["Open this page on your phone.", "Android: Chrome menu, then “Install app”.", "iPhone: Safari Share button, then “Add to Home Screen”."],
};

/** Where an ISP's website sends people to get the app. */
export default function InstallPage() {
  const { branding, tenant, isLoading } = useBranding();
  const { install, installed } = useInstallPrompt();
  const [phone] = useState(() => phoneKind());
  // ?app=staff: the ISP's staff console, linked from the staff invite email.
  const staffApp = useSearchParams()[0].get("app") === "staff";
  const apk = useQuery({
    queryKey: ["install", tenant?.slug],
    enabled: !!tenant?.slug && phone !== "ios" && !staffApp,
    queryFn: async () => {
      const r = await fetch(embedConfigUrl(tenant!.slug));
      if (!r.ok) return null;
      return ((await r.json()) as { androidAppUrl: string | null }).androidAppUrl;
    },
    retry: 1,
  });
  const brand = (branding?.appName && branding.appName !== "NetPort" ? branding.appName : tenant?.name) || "";
  const name = staffApp ? `${brand} Staff` : brand;

  if (isLoading) {
    return (
      <main className="mx-auto max-w-md space-y-4 px-5 py-16" aria-busy="true">
        <Skeleton className="h-16 w-16 rounded-xl" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-32" />
      </main>
    );
  }
  if (!tenant) {
    return (
      <main className="mx-auto max-w-md px-5 py-16">
        <h1 className="text-2xl font-semibold">Open the link from your internet provider</h1>
        <p className="mt-3 text-muted-foreground">Each provider has their own app. Ask yours for the link.</p>
      </main>
    );
  }

  const inApp = installed || runningAsApp();
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-12">
      {branding?.logoUrl ? (
        <img src={branding.logoUrl} alt="" className="h-16 w-auto max-w-[200px] self-start object-contain" />
      ) : (
        <span className="grid h-16 w-16 place-items-center rounded-xl bg-primary text-2xl font-bold text-primary-foreground">
          {name.slice(0, 1).toUpperCase()}
        </span>
      )}
      <h1 className="mt-6 font-display text-3xl font-bold">{inApp ? `${name} is on your phone` : `Get the ${name} app`}</h1>
      <p className="mt-2 text-muted-foreground">
        {staffApp
          ? "Your work console on your phone: find customers, answer tickets and chats, and check the network. It takes almost no space."
          : "Pay with M-Pesa, see when your package ends and get help. It takes almost no space."}
      </p>

      {inApp ? (
        <p className="mt-8 flex items-center gap-2 font-medium text-success">
          <CheckCircle2 className="h-5 w-5" /> Installed. Open it from your home screen.
        </p>
      ) : (
        <div className="mt-8 grid gap-3">
          {apk.data && (
            <Button asChild size="lg">
              <a href={apk.data} rel="noopener">
                <Smartphone className="mr-2 h-4 w-4" /> Get the Android app
              </a>
            </Button>
          )}
          {install && (
            <Button size="lg" variant={apk.data ? "outline" : "default"} onClick={() => void install()}>
              <Download className="mr-2 h-4 w-4" /> Install now
            </Button>
          )}
          {!install && !apk.data && (
            <ol className="grid gap-3">
              {STEPS[phone].map((s, i) => (
                <li key={s} className="flex gap-3">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold">{i + 1}</span>
                  <span className="pt-0.5">{s}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      <p className="mt-8 text-sm text-muted-foreground">
        <Link to={staffApp ? "/auth/staff" : "/auth/login"} className="font-medium text-primary">
          Use it in the browser instead
        </Link>
      </p>
      <PoweredByNetPort className="mt-10" />
    </main>
  );
}
