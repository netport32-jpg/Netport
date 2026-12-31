import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { billNoticeQuery } from "@/components/admin/billing/BillNotice";
import { ChevronRight, LogOut, Star } from "lucide-react";
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarMenuSub, SidebarMenuSubItem, SidebarHeader, SidebarFooter, useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { logout } from "@/lib/api";
import { leaveSupportSession } from "@/lib/s10-api";
import { cn } from "@/lib/utils";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { useNavCounts } from "@/lib/live";
import { useBranding } from "@/hooks/use-branding";
import { ADMIN_NAV, ALL_NAV_LINKS, NETPORT_NAV, activeLink, type NavLink, type NavSection } from "./admin-nav";
import { navPinsApi } from "@/lib/netport-feedback-api";

const MAX_PINS = 6;

const OPEN_KEY = "netport-admin-nav-open";

/** What a count on each menu link means, for screen readers and the tooltip. */
const COUNT_LABEL: Record<string, string> = {
  "/admin/tickets": "waiting for a reply",
  "/admin/inbox": "chats waiting for a person",
  "/admin/approvals": "waiting for approval",
  "/admin/requests": "new people waiting for a call",
  "/admin/payments": "payments to approve",
  "/admin/incidents": "open outages",
  "/admin/jobs": "new jobs for you",
  "/admin/billing": "NetPort bill to pay",
};

/** A count on a menu link or section. The section shows the total of its links, so nothing hides behind a closed menu. */
function CountBadge({ n, label, collapsed = false }: { n: number; label: string; collapsed?: boolean }) {
  if (!n) return null;
  if (collapsed) return <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-warning" role="img" aria-label={`${n} ${label}`} />;
  return (
    <span className="ml-auto shrink-0 rounded-full bg-warning px-1.5 py-0.5 text-[11px] font-semibold leading-none text-warning-foreground" aria-label={`${n} ${label}`} title={`${n} ${label}`}>
      {n > 99 ? "99+" : n}
    </span>
  );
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
  const visible = (nav: NavSection[]) =>
    nav.map((s) => ({ ...s, items: s.items?.filter(allowed) })).filter((s) => (s.items ? s.items.length > 0 : allowed(s)));
  const sections = visible(ADMIN_NAV);
  const netport = visible(NETPORT_NAV);
  const everySection = [...sections, ...netport];
  const current = activeLink(pathname, [
    ...everySection.flatMap((s) => s.items ?? []),
    ...everySection.filter((s) => s.to).map((s) => ({ to: s.to!, label: s.label })),
  ]);
  const currentSection = everySection.find((s) => s.to === current?.to || s.items?.some((i) => i.to === current?.to))?.id;

  // Pinned shortcuts: this person's own, saved to their account so they follow them to any device.
  const qc = useQueryClient();
  const pinsQ = useQuery({ queryKey: ["nav-pins"], queryFn: navPinsApi.get, enabled: !!session && !session.support, staleTime: Infinity });
  const pins = pinsQ.data?.pins ?? [];
  const savePins = useMutation({
    mutationFn: navPinsApi.set,
    onMutate: (next) => qc.setQueryData(["nav-pins"], { pins: next }),
    onSuccess: (d) => qc.setQueryData(["nav-pins"], d),
    onError: () => void qc.invalidateQueries({ queryKey: ["nav-pins"] }),
  });
  const counts = useNavCounts(permissionsReady && !!session && !session.support);
  const canPay = permissionsReady && !!session && !session.support && can("billing.manage");
  const bill = useQuery({ ...billNoticeQuery, enabled: canPay }).data?.bill;
  const countOf = (to: string) => counts[to] ?? (to === "/admin/billing" && bill ? 1 : 0);
  const sectionCount = (items: NavLink[]) => items.reduce((n, l) => n + countOf(l.to), 0);
  const pinned = pins.map((to) => ALL_NAV_LINKS.find((l) => l.to === to)).filter((l): l is NavLink => !!l && allowed(l));
  const canPin = !!session && !session.support;
  const togglePin = (to: string) => {
    if (pins.includes(to)) savePins.mutate(pins.filter((p) => p !== to));
    else if (pins.length < MAX_PINS) savePins.mutate([...pins, to]);
  };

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
              <CountBadge n={sectionCount(items)} label="need attention" collapsed />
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
          <CountBadge n={sectionCount(items)} label="need attention" />
          <ChevronRight className={cn(sectionCount(items) ? "ml-1" : "ml-auto", "h-4 w-4 shrink-0 opacity-60 transition-transform", isOpen && "rotate-90")} aria-hidden />
        </SidebarMenuButton>
        {isOpen && (
          <SidebarMenuSub id={subId} className="mr-0 border-sidebar-border pr-0">
            {items.map((l) => {
              const active = current?.to === l.to;
              return (
                <SidebarMenuSubItem key={l.to} className="group/pin relative">
                  <Link
                    to={l.to}
                    onClick={close}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex items-center rounded-md px-2.5 py-1.5 pr-7 text-[13.5px] transition-colors",
                      active ? "bg-sidebar-accent font-semibold text-foreground" : "text-sidebar-foreground hover:bg-sidebar-accent",
                    )}
                  >
                    <span className="truncate">{l.label}</span>
                    <CountBadge n={countOf(l.to)} label={COUNT_LABEL[l.to] ?? "new"} />
                  </Link>
                  {canPin && <PinButton pinned={pins.includes(l.to)} full={pins.length >= MAX_PINS} label={l.label} onClick={() => togglePin(l.to)} />}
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
        {pinned.length > 0 && (
          <SidebarGroup className="pb-0">
            {!collapsed && <SidebarGroupLabel className="text-[10px] font-bold uppercase tracking-wider text-sidebar-foreground/70">Pinned</SidebarGroupLabel>}
            <SidebarGroupContent>
              <nav aria-label="Pinned shortcuts">
                <SidebarMenu>
                  {pinned.map((l) => {
                    const active = current?.to === l.to;
                    return (
                      <SidebarMenuItem key={l.to} className="group/pin relative">
                        <SidebarMenuButton asChild tooltip={l.label}>
                          <Link to={l.to} onClick={close} aria-current={active ? "page" : undefined} className={cn(rowClass(active), "pr-7")}>
                            <Star className={cn("h-[18px] w-[18px] shrink-0 fill-current", active ? "text-primary" : "text-warning")} strokeWidth={2} />
                            {!collapsed && <span className="truncate">{l.label}</span>}
                            <CountBadge n={countOf(l.to)} label={COUNT_LABEL[l.to] ?? "new"} collapsed={collapsed} />
                          </Link>
                        </SidebarMenuButton>
                        {!collapsed && canPin && <PinButton pinned full={false} label={l.label} onClick={() => togglePin(l.to)} />}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </nav>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label="Admin">
              <SidebarMenu>{sections.map(renderSection)}</SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
        {netport.length > 0 && (
          <SidebarGroup className="mt-auto border-t border-sidebar-border">
            {!collapsed && (
              <SidebarGroupLabel className="text-[10px] font-bold uppercase tracking-wider text-sidebar-foreground/70">Your NetPort account</SidebarGroupLabel>
            )}
            <SidebarGroupContent>
              <nav aria-label="Your NetPort account">
                <SidebarMenu>{netport.map(renderSection)}</SidebarMenu>
              </nav>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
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
            <Link to="/admin/security" onClick={close} className="min-w-0 flex-1 rounded-md hover:underline" title="Your sign-in and two-step verification">
              <p className="truncate text-xs font-semibold text-sidebar-foreground">{session?.user.fullName}</p>
              <p className="truncate text-[10px] text-sidebar-foreground/75">
                {session?.staffRoles.map((r) => r.name).join(", ") || session?.tenant?.name} · Your sign-in
              </p>
            </Link>
            <Button variant="ghost" size="icon" onClick={handleLogout} className="h-7 w-7 text-sidebar-foreground hover:bg-sidebar-accent">
              <LogOut className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}

/** The star beside a menu link: pin it to the top of the sidebar, or unpin it. */
function PinButton({ pinned, full, label, onClick }: { pinned: boolean; full: boolean; label: string; onClick: () => void }) {
  const disabled = !pinned && full;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pinned}
      aria-label={pinned ? `Unpin ${label}` : `Pin ${label} to the top`}
      title={disabled ? `Up to ${MAX_PINS} shortcuts` : pinned ? "Unpin" : "Pin to the top"}
      className={cn(
        "absolute right-1 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded text-sidebar-foreground/60 transition-opacity hover:text-warning focus-visible:opacity-100 disabled:cursor-not-allowed",
        pinned ? "opacity-100 text-warning" : "opacity-0 group-hover/pin:opacity-100",
      )}
    >
      <Star className={cn("h-3.5 w-3.5", pinned && "fill-current")} />
    </button>
  );
}
