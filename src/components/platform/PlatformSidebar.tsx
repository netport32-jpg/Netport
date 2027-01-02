import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard, Building2, Receipt, Package, Activity, LogOut, Crown, BookOpen, Scale, ShieldAlert, Fingerprint, MessageSquare, Landmark, Bot, HeartPulse, RadioTower, Users, Lightbulb, TrendingUp, FileCheck2,
} from "lucide-react";
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent,
  SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarHeader, SidebarFooter, useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/stores/auth";
import { logout } from "@/lib/api";
import { cn } from "@/lib/utils";

type Item = { to: string; label: string; icon: typeof LayoutDashboard; end?: boolean };

/**
 * Grouped by what the owner is doing: today's picture, the ISPs (customers of NetPort), money in,
 * what NetPort resells, the platform itself, and NetPort's own team and security.
 */
const GROUPS: { label: string; items: Item[] }[] = [
  { label: "Today", items: [{ to: "/platform", label: "Overview", icon: LayoutDashboard, end: true }] },
  {
    label: "ISPs",
    items: [
      { to: "/platform/tenants", label: "Tenants (ISPs)", icon: Building2 },
      { to: "/platform/health", label: "ISP health", icon: HeartPulse },
      { to: "/platform/feedback", label: "ISP feedback", icon: Lightbulb },
    ],
  },
  {
    label: "Money",
    items: [
      { to: "/platform/business", label: "Business", icon: TrendingUp },
      { to: "/platform/billing", label: "SaaS billing", icon: Receipt },
      { to: "/platform/receiving", label: "Receiving", icon: Landmark },
      { to: "/platform/tax", label: "Tax invoices", icon: FileCheck2 },
      { to: "/platform/plans", label: "Prices", icon: Package },
    ],
  },
  {
    label: "Resale",
    items: [
      { to: "/platform/messaging", label: "SMS and credits", icon: MessageSquare },
      { to: "/platform/assistant", label: "Assistant credit", icon: Bot },
    ],
  },
  {
    label: "Platform",
    items: [
      { to: "/platform/status", label: "Status page", icon: RadioTower },
      { to: "/platform/docs", label: "Docs", icon: BookOpen },
      { to: "/platform/records", label: "Policies & records", icon: Scale },
    ],
  },
  {
    label: "Team & security",
    items: [
      { to: "/platform/team", label: "Team & roles", icon: Users },
      { to: "/platform/security", label: "Security", icon: ShieldAlert },
      { to: "/platform/audit", label: "Platform audit", icon: Activity },
      { to: "/platform/account", label: "Your sign-in", icon: Fingerprint },
    ],
  },
];

const ROLE_LABEL: Record<string, string> = { owner: "Owner", finance: "Finance", support: "Support", viewer: "Read-only" };

export function PlatformSidebar() {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const session = useAuth((s) => s.session);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const handleLogout = async () => {
    await logout();
    navigate("/auth/platform", { replace: true });
  };

  return (
    <Sidebar collapsible="icon" className="border-r border-sidebar-border">
      <SidebarHeader className="border-b border-sidebar-border bg-sidebar">
        <div className="flex items-center gap-2 px-2 py-2">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-brand text-primary-foreground shadow-brand">
            <Crown className="h-5 w-5" strokeWidth={2.4} />
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <p className="text-sm font-semibold leading-tight text-sidebar-foreground">NetPort SaaS</p>
              <p className="text-[10px] uppercase tracking-wider text-sidebar-foreground/75">Platform console</p>
            </div>
          )}
        </div>
      </SidebarHeader>

      <SidebarContent className="bg-sidebar">
        {GROUPS.map((g) => (
          <SidebarGroup key={g.label} className="py-1">
            {!collapsed && (
              <SidebarGroupLabel className="text-[10px] font-bold uppercase tracking-wider text-sidebar-foreground/70">{g.label}</SidebarGroupLabel>
            )}
            <SidebarGroupContent>
              <SidebarMenu>
                {g.items.map(({ to, label, icon: Icon, end }) => {
                  const isActive = pathname === to || (!end && pathname.startsWith(`${to}/`));
                  return (
                    <SidebarMenuItem key={to}>
                      <SidebarMenuButton asChild tooltip={label}>
                        {/* A plain string className: `asChild` can't merge NavLink's function form. */}
                        <Link
                          to={to}
                          aria-current={isActive ? "page" : undefined}
                          className={cn(
                            "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-semibold transition-colors",
                            isActive
                              ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-sm"
                              : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                          )}
                        >
                          <Icon className="h-[18px] w-[18px] shrink-0" strokeWidth={2.4} />
                          {!collapsed && <span className="truncate">{label}</span>}
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border bg-sidebar p-3">
        {collapsed ? (
          <Button variant="ghost" size="icon" onClick={handleLogout} className="text-sidebar-foreground">
            <LogOut className="h-4 w-4" />
          </Button>
        ) : (
          <div className="flex items-center gap-3 rounded-lg bg-sidebar-accent/40 p-2">
            <div className="grid h-8 w-8 place-items-center rounded-full bg-gradient-brand text-xs font-bold text-primary-foreground">
              {session?.user.fullName?.charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-sidebar-foreground">{session?.user.fullName}</p>
              <p className="truncate text-[10px] text-sidebar-foreground/75">{ROLE_LABEL[session?.platformRole ?? "owner"]} · {session?.user.email}</p>
            </div>
            <Button variant="ghost" size="icon" onClick={handleLogout} className="h-7 w-7 text-sidebar-foreground">
              <LogOut className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
