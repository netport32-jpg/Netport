import { Link } from "react-router-dom";
import { ArrowRight, MessageCircle } from "lucide-react";
import { useBranding } from "@/hooks/use-branding";
import { useTenantPwa } from "@/hooks/use-tenant-pwa";
import { whatsappHref } from "@/components/customer/helpers";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { PwaInstallBanner } from "@/components/shared/PwaInstallBanner";
import { PoweredByNetPort } from "@/components/shared/PoweredByNetPort";

/**
 * First viewport on a resolved tenant host: the ISP's branded portal,
 * not NetPort SaaS marketing.
 */
export default function TenantPortalLanding() {
  const { branding, tenant, isLoading, isError } = useBranding();
  const appName = branding?.appName || tenant?.name || "Customer portal";
  const headline = branding?.landingHeadline?.trim() || appName;
  const ctaLabel = branding?.landingCtaLabel?.trim() || "Sign in";
  const ctaUrl = branding?.landingCtaUrl?.trim() || "/auth/login";
  const wa = whatsappHref(branding?.whatsappNumber);

  useTenantPwa({
    slug: tenant?.slug,
    appName,
    themeColor: branding?.primaryColor,
    logoUrl: branding?.logoUrl,
  });

  if (isLoading) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <div className="h-10 w-48 animate-pulse rounded-lg bg-muted" />
      </div>
    );
  }

  if (isError || !tenant) {
    return (
      <div className="grid min-h-screen place-items-center bg-background px-6 text-center">
        <div className="max-w-md space-y-4">
          <h1 className="font-display text-2xl font-semibold tracking-tight">Portal not found</h1>
          <p className="text-sm text-muted-foreground">
            This address is not linked to an active ISP. Ask your provider for the correct link.
          </p>
        </div>
      </div>
    );
  }

  const ctaIsExternal = /^https:\/\//i.test(ctaUrl);

  return (
    <div className="relative min-h-screen overflow-hidden bg-background">
      <div className="absolute inset-x-0 top-0 h-2 bg-primary" aria-hidden />
      <div className="absolute right-4 top-4 z-10 safe-top">
        <ThemeToggle />
      </div>
      <main className="relative mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-16">
        <div className="space-y-8">
          <div className="space-y-4">
            {branding?.logoUrl ? (
              <img src={branding.logoUrl} alt="" className="h-12 w-auto max-w-[200px] object-contain" />
            ) : (
              <p className="text-base font-semibold text-muted-foreground">{appName}</p>
            )}
            <h1 className="font-display text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
              {headline}
            </h1>
            <p className="max-w-md text-base text-muted-foreground">
              {branding?.supportBanner?.trim() ||
                "Pay with M-Pesa, see when your package ends and get help."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button asChild size="lg">
              {ctaIsExternal ? (
                <a href={ctaUrl} rel="noopener noreferrer">
                  {ctaLabel} <ArrowRight className="ml-2 h-4 w-4" />
                </a>
              ) : (
                <Link to={ctaUrl.startsWith("/") ? ctaUrl : "/auth/login"}>
                  {ctaLabel} <ArrowRight className="ml-2 h-4 w-4" />
                </Link>
              )}
            </Button>
            {wa && (
              <Button asChild size="lg" variant="outline">
                <a href={wa} target="_blank" rel="noopener noreferrer">
                  <MessageCircle className="mr-2 h-4 w-4" /> WhatsApp support
                </a>
              </Button>
            )}
          </div>
        </div>
        <PoweredByNetPort className="mt-16" />
      </main>
      <PwaInstallBanner appName={appName} />
    </div>
  );
}
