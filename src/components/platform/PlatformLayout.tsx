import { Outlet, useLocation } from "react-router-dom";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { StatusBadge } from "@/components/ui/status-badge";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { WhatsNewBanner, WhatsNewButton } from "@/components/shared/WhatsNew";
import { PlatformSidebar } from "./PlatformSidebar";

const titles: Record<string, string> = {
  "/platform": "Platform overview",
  "/platform/business": "Business",
  "/platform/tenants": "Tenants",
  "/platform/billing": "SaaS billing",
  "/platform/plans": "Prices",
  "/platform/audit": "Platform audit",
  "/platform/records": "Policies & records",
  "/platform/team": "Team & roles",
  "/platform/feedback": "ISP feedback",
  "/platform/health": "ISP health",
  "/platform/status": "Status page",
  "/platform/whats-new": "What's new",
  "/platform/security": "Security events",
};

export function PlatformLayout() {
  const location = useLocation();
  const title =
    titles[location.pathname] ??
    (location.pathname.startsWith("/platform/tenants/") ? "Tenant detail" : "Platform");

  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full bg-muted/30">
        <PlatformSidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-border/60 bg-background/80 px-4 backdrop-blur-xl">
            <SidebarTrigger />
            <h1 className="text-base font-semibold tracking-tight">{title}</h1>
            <StatusBadge status="lead" label="Platform" tone="neutral" className="ml-1" />
            <div className="ml-auto flex items-center gap-1">
              <WhatsNewButton to="/platform/whats-new" />
              <ThemeToggle />
            </div>
          </header>
          {location.pathname !== "/platform/whats-new" && <WhatsNewBanner to="/platform/whats-new" />}
          <main className="flex-1">
            <div className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 md:py-8">
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
