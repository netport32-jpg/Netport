import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, LogOut } from "lucide-react";
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarMenuSub, SidebarMenuSubItem, SidebarHeader, SidebarFooter, useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { logout } from "@/lib/api";
import { leaveSupportSession } from "@/lib/s10-api";
import { cn } from "@/lib/utils";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { inboxApi } from "@/lib/s9-api";
import { useBranding } from "@/hooks/use-branding";
import { ADMIN_NAV, activeLink, type NavLink, type NavSection } from "./admin-nav";

const OPEN_KEY = "netport-admin-nav-open";

/** Chats waiting for a person, so a handoff is seen from any admin page. */
function WaitingBadge({ collapsed }: { collapsed: boolean }) {
  const { data } = useQuery({ queryKey: ["inbox-waiting"], queryFn: () => inboxApi.list("waiting", undefined, 1, 1), refetchInterval: 30_000 });
  const n = data?.counts.waiting ?? 0;
  if (!n) return null;
  if (collapsed) return <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-warning" role="img" aria-label={`${n} waiting`} />;
  return <span className="ml-auto rounded-full bg-warning px-1.5 py-0.5 text-[11px] leading-none text-warning-foreground" aria-label={`${n} waiting`}>{n > 99 ? "99+" : n}</span>;
}

export function AdminSidebar() {
  const { state, isMobile, setOpenMobile } = useSidebar();
  const collapsed = state === "collapsed" && !isMobile;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { can, canAny, permissionsReady, session } = useAdminPermissions();
  const { branding } = useBranding();

  const allowed = (l: { perm?: NavLink["perm"] }) =>
    !l.perm || (permissionsReady && (Array.isArray(l.perm) ? canAny(l.perm) : can(l.perm)));
  const sections = ADMIN_NAV.map((s) => ({ ...s, items: s.items?.filter(allowed) })).filter(
    (s) => (s.items ? s.items.length > 0 : allowed(s)),
  );
  const current = activeLink(pathname, [
    ...sections.flatMap((s) => s.items ?? []),
    ...sections.filter((s) => s.to).map((s) => ({ to: s.to!, label: s.label })),
  ]);
  const currentSection = sections.find((s) => s.to === current?.to || s.items?.some((i) => i.to === current?.to))?.id;

  // Open sections are remembered; the one holding the current page always opens.
  const [open, setOpen] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as string[];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    if (currentSection && !open.includes(currentSection)) setOpen((o) => [...o, currentSection]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSection]);
  useEffect(() => localStorage.setItem(OPEN_KEY, JSON.stringify(open)), [open]);
  const toggle = (id: string) => setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));
  const close = () => isMobile && setOpenMobile(false);

  const handleLogout = async () => {
    // Signing out here would end the platform owner's own session instead of the visit.
    if (session?.support) return leaveSupportSession(session.tenant?.id);
    await logout();
    navigate("/auth/staff", { replace: true });
  };

  const rowClass = (active: boolean) =>
    cn(
      "relative flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-semibold transition-colors",
      active
        ? "bg-sidebar-accent text-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-primary"
        : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
    );

  const renderSection = (s: NavSection) => {
    const Icon = s.icon;
    const inSection = currentSection === s.id;
    if (s.to) {
      return (
        <SidebarMenuItem key={s.id}>
          <SidebarMenuButton asChild tooltip={s.label}>
            <Link to={s.to} onClick={close} aria-current={inSection ? "page" : undefined} className={rowClass(inSection)}>
              <Icon className={cn("h-[18px] w-[18px] shrink-0", inSection && "text-primary")} strokeWidth={2.4} />
              {!collapsed && <span className="truncate">{s.label}</span>}
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      );
    }
    const items = s.items ?? [];
    if (collapsed) {
      // Icon rail: the section icon goes to its first page; the tooltip names the section.
      return (
        <SidebarMenuItem key={s.id}>
          <SidebarMenuButton asChild tooltip={s.label}>
            <Link to={items[0].to} className={rowClass(inSection)} aria-label={s.label}>
              <Icon className={cn("h-[18px] w-[18px] shrink-0", inSection && "text-primary")} strokeWidth={2.4} />
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      );
    }
    const isOpen = open.includes(s.id);
    const subId = `nav-${s.id}`;
    return (
      <SidebarMenuItem key={s.id}>
        <SidebarMenuButton
          type="button"
          onClick={() => toggle(s.id)}
          aria-expanded={isOpen}
          aria-controls={subId}
          className={cn(rowClass(false), inSection && !isOpen && "text-foreground")}
        >
          <Icon className={cn("h-[18px] w-[18px] shrink-0", inSection && "text-primary")} strokeWidth={2.4} />
          <span className="truncate">{s.label}</span>
          {s.id === "support" && !isOpen && <WaitingBadge collapsed={false} />}
          <ChevronRight className={cn("ml-auto h-4 w-4 shrink-0 opacity-60 transition-transform", isOpen && "rotate-90")} aria-hidden />
        </SidebarMenuButton>
        {isOpen && (
          <SidebarMenuSub id={subId} className="mr-0 border-sidebar-border pr-0">
            {items.map((l) => {
              const active = current?.to === l.to;
              return (
                <SidebarMenuSubItem key={l.to}>
                  <Link
                    to={l.to}
                    onClick={close}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex items-center rounded-md px-2.5 py-1.5 text-[13.5px] transition-colors",
                      active ? "bg-sidebar-accent font-semibold text-foreground" : "text-sidebar-foreground hover:bg-sidebar-accent",
                    )}
                  >
                    <span className="truncate">{l.label}</span>
                    {l.to === "/admin/inbox" && <WaitingBadge collapsed={false} />}
                  </Link>
                </SidebarMenuSubItem>
              );
            })}
          </SidebarMenuSub>
        )}
      </SidebarMenuItem>
    );
  };

  return (
    <Sidebar collapsible="icon" className="border-r border-sidebar-border">
      <SidebarHeader className="border-b border-sidebar-border bg-sidebar">
        <div className="flex items-center gap-2 px-2 py-2">
          {collapsed ? (
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground" aria-hidden>
              {(session?.tenant?.name ?? "N").charAt(0)}
            </span>
          ) : (
            <div className="min-w-0">
              <BrandLogo tenantName={session?.tenant?.name ?? "NetPort"} logoUrl={branding?.logoUrl} className="max-w-full" />
              <p className="mt-0.5 text-xs text-sidebar-foreground/75">Admin console</p>
            </div>
          )}
        </div>
      </SidebarHeader>

      <SidebarContent className="bg-sidebar">
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label="Admin">
              <SidebarMenu>{sections.map(renderSection)}</SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border bg-sidebar p-3">
        {collapsed ? (
          <Button variant="ghost" size="icon" onClick={handleLogout} className="text-sidebar-foreground hover:bg-sidebar-accent">
            <LogOut className="h-4 w-4" />
          </Button>
        ) : (
          <div className="flex items-center gap-3 rounded-lg bg-sidebar-accent/40 p-2">
            <div className="grid h-8 w-8 place-items-center rounded-full bg-primary text-primary-foreground text-xs font-bold">
              {session?.user.fullName?.charAt(0) ?? "?"}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-sidebar-foreground">{session?.user.fullName}</p>
              <p className="truncate text-[10px] text-sidebar-foreground/75">
                {session?.staffRoles.map((r) => r.name).join(", ") || session?.tenant?.name}
              </p>
            </div>
            <Button variant="ghost" size="icon" onClick={handleLogout} className="h-7 w-7 text-sidebar-foreground hover:bg-sidebar-accent">
              <LogOut className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
