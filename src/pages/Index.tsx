import { lazy, Suspense } from "react";
import { SiteHeader } from "@/components/landing/SiteHeader";
import { Hero } from "@/components/landing/Hero";
import { useLightPage } from "@/components/landing/useLightPage";
import { isTenantSurface } from "@/lib/tenant-host";
import TenantPortalLanding from "@/pages/TenantPortalLanding";

const HomeSections = lazy(() => import("@/components/landing/HomeSections"));
const SiteFooter = lazy(() => import("@/components/landing/SiteFooter").then((m) => ({ default: m.SiteFooter })));

const TITLE = "NetPort: billing, M-Pesa, MikroTik and hotspot for ISPs in Kenya";

/** NetPort's own address shows the site for ISP owners. An ISP's address shows that ISP's portal. */
const Index = () => (isTenantSurface() ? <TenantPortalLanding /> : <MarketingHome />);

function MarketingHome() {
  useLightPage(TITLE);
  return (
    <div className="mk min-h-screen">
      <SiteHeader />
      <main id="main">
        <Hero />
        <Suspense fallback={<div className="min-h-[60vh]" aria-hidden="true" />}>
          <HomeSections />
        </Suspense>
      </main>
      <Suspense fallback={null}>
        <SiteFooter />
      </Suspense>
    </div>
  );
}

export default Index;
