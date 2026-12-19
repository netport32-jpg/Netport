import { Link, Outlet } from "react-router-dom";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { useBranding } from "@/hooks/use-branding";

/**
 * Shell for every sign-in screen. On an ISP's address it is the ISP's own page, in their colour;
 * on NetPort's address it is for people who run an ISP.
 */
export function AuthLayout() {
  const { branding, tenant, onTenantSurface } = useBranding();
  const appName = onTenantSurface ? branding?.appName || tenant?.name || null : null;
  const year = new Date().getFullYear();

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
          <div className="relative h-full min-h-screen overflow-hidden bg-[#14171A]">
            <img src="/site/rack-1000.webp" alt="" width={1000} height={1062} className="absolute inset-0 h-full w-full object-cover" />
            <Link to="/" aria-label="NetPort home" className="absolute left-8 top-8 rounded-lg bg-white px-3 py-2">
              <BrandLogo />
            </Link>
            <div className="absolute inset-x-0 bottom-0 bg-signal p-8 text-signal-foreground">
              <p className="max-w-sm font-display text-2xl font-bold leading-snug">Billing, hotspot and support for Kenyan ISPs.</p>
            </div>
          </div>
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
