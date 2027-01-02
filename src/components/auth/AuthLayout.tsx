import { Link, Outlet, useLocation } from "react-router-dom";
import { TRIAL } from "@/config/pricing";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { useBranding } from "@/hooks/use-branding";
import { usePageTitle } from "@/site/head";

/**
 * Shell for every sign-in screen. On an ISP's address it is the ISP's own page, in their colour;
 * on NetPort's address it is for people who run an ISP.
 */
export function AuthLayout() {
  const { branding, tenant, onTenantSurface } = useBranding();
  const appName = onTenantSurface ? branding?.appName || tenant?.name || null : null;
  const year = new Date().getFullYear();
  const { pathname } = useLocation();
  usePageTitle(onTenantSurface ? null : pathname.endsWith("/signup") ? "Start your free trial | NetPort" : "Log in to NetPort");

  return (
    <div className="min-h-screen bg-background lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <aside className="hidden lg:block">
        {onTenantSurface ? (
          <div className="flex h-full flex-col justify-between bg-primary p-12 text-primary-foreground">
            {branding?.logoUrl ? (
              <span className="self-start rounded-lg bg-white p-3">
                <img src={branding.logoUrl} alt={appName ?? ""} className="h-10 w-auto max-w-[200px] object-contain" />
              </span>
            ) : (
              <span />
            )}
            <div>
              <p className="max-w-sm font-display text-4xl font-bold leading-tight">{appName}</p>
              <p className="mt-4 max-w-xs text-lg">Pay with M-Pesa, see when your package ends and get help.</p>
            </div>
          </div>
        ) : (
          <NetPortSide signup={pathname.endsWith("/signup")} />
        )}
      </aside>

      <main className="flex min-h-screen flex-col px-5 py-6 sm:px-8 lg:px-12">
        <header className="flex items-center justify-between">
          <Link to="/" className="lg:invisible" aria-label="Home">
            <BrandLogo tenantName={appName} logoUrl={appName ? branding?.logoUrl : null} />
          </Link>
          <ThemeToggle />
        </header>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-md">
            <Outlet />
          </div>
        </div>
        <footer className="text-center text-xs text-muted-foreground">
          © {year} {appName ?? "NetPort"}
        </footer>
      </main>
    </div>
  );
}

const TRIAL_GETS = [
  "Every feature, including the customer app, hotspot and WhatsApp",
  "As many customers, routers and staff as you have",
  "M‑Pesa straight into your own Paybill or Till",
  "No card. If it isn't for you, just stop",
];

const NEXT = ["Confirm your email", "Paste one line into a MikroTik", "Take a test payment and watch the customer come online"];

/** NetPort's own address: on sign-up, what the trial gives and what happens next; on sign-in, a short welcome back. */
function NetPortSide({ signup }: { signup: boolean }) {
  return (
    <div className="relative flex h-full min-h-screen flex-col justify-between overflow-hidden bg-[#14171A] p-10 text-white xl:p-14">
      <svg className="pointer-events-none absolute -right-10 -top-10 h-64 w-64 opacity-90" viewBox="0 0 400 400" fill="none" aria-hidden="true">
        <path d="M20 380 C 120 300, 60 180, 200 160 S 360 60, 390 10" stroke="#FFD500" strokeWidth="10" strokeLinecap="round" />
      </svg>
      <Link to="/" aria-label="NetPort home" className="relative self-start rounded-lg bg-white px-3 py-2">
        <BrandLogo wordmarkClassName="text-[#14171A]" />
      </Link>
      {signup ? (
        <div className="relative max-w-md">
          <p className="text-sm font-bold uppercase tracking-wider text-[#FFD500]">{TRIAL.days}-day free trial</p>
          <p className="mt-3 font-display text-4xl font-bold leading-[1.1] tracking-tight">Run your ISP on NetPort for {TRIAL.days} days, free.</p>
          <ul className="mt-8 space-y-3 text-[15px] text-[#d3d8dd]">
            {TRIAL_GETS.map((t) => (
              <li key={t} className="flex gap-3">
                <span className="mt-1.5 h-2.5 w-2.5 flex-none rounded-full bg-[#4fd18b]" aria-hidden="true" />
                {t}
              </li>
            ))}
          </ul>
          <p className="mt-10 text-sm font-semibold text-white">What happens next</p>
          <ol className="mt-3 space-y-2 text-[15px] text-[#d3d8dd]">
            {NEXT.map((t, i) => (
              <li key={t} className="flex gap-3">
                <span className="grid h-6 w-6 flex-none place-items-center rounded-full bg-[#FFD500] text-xs font-bold text-[#14171A]">{i + 1}</span>
                {t}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <div className="relative max-w-md">
          <p className="font-display text-4xl font-bold leading-[1.1] tracking-tight">Welcome back.</p>
          <p className="mt-4 text-lg text-[#d3d8dd]">Payments matched, customers online, tickets waiting: it's all where you left it.</p>
        </div>
      )}
      <p className="relative text-sm text-[#9aa3ab]">Billing, M‑Pesa, MikroTik and hotspot for internet providers in Kenya.</p>
    </div>
  );
}
