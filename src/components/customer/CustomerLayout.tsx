import { DemoBanner } from "@/components/shared/DemoBadge";
import { lazy } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { OutageBanner } from "./OutageBanner";
import { TechnicianVisitCard } from "./TechnicianVisitCard";
import { TermsGate } from "./TermsGate";
import { NotificationBell, PushPrompt } from "./NotificationBell";
import {
  LayoutDashboard, CreditCard, Receipt, LifeBuoy, User, LogOut, Wifi, Gift, Activity,
} from "lucide-react";
import { BottomNav } from "@/components/customer/BottomNav";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { Button } from "@/components/ui/button";
import { logout } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { useBranding } from "@/hooks/use-branding";
import { cn } from "@/lib/utils";

const PayOnlyLayout = lazy(() => import("@/pages/app/PayToReconnectPage").then((m) => ({ default: m.PayOnlyLayout })));

const sideItems = [
  { to: "/app", label: "Home", icon: LayoutDashboard, end: true, flag: null as null | "routerSelfService" | "referrals" },
  { to: "/app/subscription", label: "Plans & pay", icon: CreditCard, flag: null },
  { to: "/app/payments", label: "Payments", icon: Receipt, flag: null },
  { to: "/app/usage", label: "Usage", icon: Activity, flag: null },
  { to: "/app/router", label: "My router", icon: Wifi, flag: "routerSelfService" as const },
  // Chat, contacts, tickets and ratings all live on Support: one place to get help.
  { to: "/app/support", label: "Support", icon: LifeBuoy, flag: null },
  { to: "/app/referrals", label: "Referrals", icon: Gift, flag: "referrals" as const },
  { to: "/app/profile", label: "Account", icon: User, flag: null },
];

export function CustomerLayout() {
  const session = useAuth((s) => s.session);
  const { flag, branding, tenant } = useBranding();
  // Customers see their ISP, never NetPort.
  const ispLogo = <BrandLogo tenantName={branding?.appName || tenant?.name || session?.tenant?.name || " "} logoUrl={branding?.logoUrl} />;
  const navigate = useNavigate();
  const visible = sideItems.filter((i) => !i.flag || flag(i.flag));

  const handleLogout = async () => {
    await logout();
    navigate("/auth/login", { replace: true });
  };

  if (session?.payOnly) return <PayOnlyLayout session={session} />;

  return (
    <div className="min-h-screen bg-background">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-border bg-card md:flex">
        <div className="flex h-14 items-center justify-between pl-5 pr-2">
          {ispLogo}
          <NotificationBell />
        </div>
        <nav className="flex-1 space-y-0.5 px-3" aria-label="Account">
          {visible.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-fast",
                  isActive
                    ? "bg-primary-soft text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )
              }
            >
              <Icon className="h-[18px] w-[18px]" strokeWidth={2.2} aria-hidden />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-border p-4">
          <div className="flex items-center gap-3 rounded-lg bg-surface-sunken p-3">
            <div className="grid h-9 w-9 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
              {session?.user.fullName.charAt(0)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{session?.user.fullName}</p>
              <p className="truncate font-mono text-xs text-muted-foreground">{session?.user.accountNumber}</p>
            </div>
            <Button variant="ghost" size="icon" onClick={handleLogout} aria-label="Log out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
          {branding?.appName && (
            <p className="mt-2 px-1 text-2xs text-muted-foreground">{branding.appName}</p>
          )}
        </div>
      </aside>

      <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-sm md:hidden safe-top">
        <div className="flex h-14 items-center justify-between px-4">
          {ispLogo}
          <div className="flex items-center gap-0.5">
            <ThemeToggle className="h-11 w-11" />
            <NotificationBell />
            <Button variant="ghost" size="icon" className="h-11 w-11" onClick={handleLogout} aria-label="Log out">
              <LogOut className="h-5 w-5" />
            </Button>
          </div>
        </div>
      </header>

      <main className="md:pl-60">
        <DemoBanner />
        <div className="mx-auto max-w-3xl px-4 pb-28 pt-4 md:max-w-4xl md:px-8 md:pb-12 md:pt-8">
          <OutageBanner />
          <PushPrompt />
          <TechnicianVisitCard />
          <Outlet />
        </div>
      </main>

      <BottomNav />
      <TermsGate />
    </div>
  );
}
