import { DemoBanner } from "@/components/shared/DemoBadge";
import { Outlet, useLocation, Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { ALL_NAV_LINKS, activeLink } from "@/components/admin/admin-nav";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { AlertTriangle, Building2, ShieldAlert } from "lucide-react";
import { GlobalSearch } from "@/components/admin/GlobalSearch";
import { formatDate } from "@/lib/format";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { useLiveConsole } from "@/lib/live";
import { Skeleton } from "@/components/ui/skeleton";
import { kesText } from "@/lib/messages-api";
import { adminApi } from "@/lib/admin-api";
import { cn } from "@/lib/utils";
import { LimitBanner } from "@/components/admin/PlanLimits";
import { BillNotice } from "@/components/admin/billing/BillNotice";
import { SupportActiveBanner, SupportSessionBanner } from "@/components/admin/SupportAccess";
import { WhatsNewBanner, WhatsNewButton } from "@/components/shared/WhatsNew";
import { PwaInstallBanner } from "@/components/shared/PwaInstallBanner";

/** Pages that aren't in the menu (or are named differently at the top of the page). */
const titles: Record<string, string> = {
  "/admin": "Overview",
  "/admin/finance": "Finance",
  "/admin/invoices": "Invoices & quotes",
  "/admin/expenses": "Expenses & VAT",
  "/admin/developers": "Developers",
  "/admin/data": "Data & recovery",
  "/admin/network": "Network",
  "/admin/whats-new": "What's new",
};

export function AdminLayout() {
  const location = useLocation();
  const { session, permissionsReady, can, canAny } = useAdminPermissions();
  const tenantName = session?.tenant?.name;
  const tenantStatus = session?.tenant?.status;
  const saasLocked = tenantStatus === "suspended" || tenantStatus === "purge_scheduled";
  // Live updates while signed in (not during a NetPort support visit).
  useLiveConsole(permissionsReady && !!session && !session.support && !saasLocked);
  const onBilling = location.pathname.startsWith("/admin/billing");
  const navHit = activeLink(location.pathname, ALL_NAV_LINKS);
  const title =
    titles[location.pathname] ??
    (location.pathname.startsWith("/admin/customers/") && !/^\/admin\/customers\/(import|changes)/.test(location.pathname) ? "Customer detail" : navHit?.label ?? "Admin");

  const sec = session?.security;
  /** Required but not set up: the date the grace ends, or true if no date is known. */
  const mfaDue = sec && sec.mfaRequired && !sec.mfaEnrolled ? (sec.mfaSetupBy ?? true) : null;

  const { data: smsBal } = useQuery({
    queryKey: ["admin", "messaging-credits"],
    queryFn: adminApi.getMessagingCredits,
    enabled: permissionsReady && canAny(["billing.manage", "messages.wallet"]) && !saasLocked,
    staleTime: 60_000,
    retry: false,
  });

  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full bg-background">
        <AdminSidebar />

        <div className="flex min-w-0 flex-1 flex-col">
          {session?.support && <SupportSessionBanner session={session} />}
          <header className={cn("sticky z-20 flex h-14 items-center gap-3 border-b border-border bg-background/90 px-4 backdrop-blur-xl", session?.support ? "top-11" : "top-0")}>
            <SidebarTrigger />
            <div className="hidden md:block">
              <h1 className="text-base font-semibold tracking-tight">{title}</h1>
            </div>
            {can("customers.search") && location.pathname !== "/admin/queue" && (
              <div className="ml-2 hidden flex-1 sm:block">
                <GlobalSearch />
              </div>
            )}
            <div className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
              {tenantName && (
                <>
                  <Building2 className="h-4 w-4" />
                  <span className="truncate font-medium">{tenantName}</span>
                </>
              )}
              {!session?.support && <WhatsNewButton to="/admin/whats-new" />}
              <ThemeToggle />
            </div>
          </header>

          {saasLocked && !onBilling && (
            <div className="flex items-start gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2 text-sm text-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                {session?.tenant?.closedAt ? "This account is closed. You can read and download your data, but not change it." : "Workspace suspended for unpaid NetPort fees."}{" "}
                <Link to="/admin/billing" className="font-semibold underline underline-offset-2">
                  {session?.tenant?.closedAt ? "See what you can do" : "Open Billing to pay and restore access"}
                </Link>
              </p>
            </div>
          )}

          {!saasLocked && !onBilling && session?.tenant?.closingAt && can("billing.manage") && (
            <div className="flex items-start gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2 text-sm text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p>
                This account closes on {formatDate(session.tenant.closingAt)}.{" "}
                <Link to="/admin/billing" className="font-semibold underline underline-offset-2">
                  See or cancel
                </Link>
              </p>
            </div>
          )}

          {permissionsReady && !session?.support && <SupportActiveBanner canManage={can("settings.rules")} />}

          {mfaDue && location.pathname !== "/admin/security" && (
            <div className="flex items-start gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2 text-sm text-warning">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                Your account needs two-step sign-in{mfaDue !== true ? ` by ${formatDate(mfaDue)}` : ""}.{" "}
                <Link to="/admin/security" className="font-semibold underline underline-offset-2">
                  Set it up now (1 minute)
                </Link>
              </p>
            </div>
          )}

          {smsBal?.lowBalance && location.pathname !== "/admin/messages" && location.pathname !== "/admin/billing/sms" && (
            <div className="flex items-start gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2 text-sm text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                {smsBal.level === "empty" || smsBal.balanceKes <= 0 ? "Messages have stopped: your message balance is used up" : smsBal.level === "urgent" ? `Urgent: only ${kesText(smsBal.balanceKes)} left for messages` : `Your message balance is low: ${kesText(smsBal.balanceKes)} left`}.{" "}
                <Link to="/admin/billing/sms" className="font-semibold underline underline-offset-2">
                  Top up
                </Link>
              </p>
            </div>
          )}

          {permissionsReady && can("billing.manage") && !saasLocked && !onBilling && !session?.support && <BillNotice />}
          {permissionsReady && can("billing.manage") && !saasLocked && !onBilling && <LimitBanner />}
          {!session?.support && location.pathname !== "/admin/whats-new" && <WhatsNewBanner to="/admin/whats-new" />}

          <DemoBanner />
          <main className="flex-1">
            <div className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 md:py-8">
              {!permissionsReady ? (
                <div className="space-y-3" aria-busy="true" aria-label="Loading permissions">
                  <Skeleton className="h-8 w-48" />
                  <Skeleton className="h-32 w-full rounded-xl" />
                  <Skeleton className="h-64 w-full rounded-xl" />
                </div>
              ) : (
                <Outlet />
              )}
            </div>
          </main>
          {!session?.support && <PwaInstallBanner app="staff" appName={tenantName} />}
        </div>
      </div>
    </SidebarProvider>
  );
}
