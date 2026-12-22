import {
  LayoutDashboard, Users, Wallet, LifeBuoy, Network, Wifi, Megaphone, BarChart3, UserCog, Settings, MessagesSquare, Receipt,
  type LucideIcon,
} from "lucide-react";
import type { PermissionCode } from "@/lib/rbac";
import { SEE_INCIDENTS } from "@/lib/incidents-api";
import { SEE_COMPENSATION, SEE_JOBS } from "@/lib/operations-api";

/** `perm`: one code, or a list where holding any one is enough. */
export type NavLink = { to: string; label: string; perm?: PermissionCode | PermissionCode[] };
export type NavSection = { id: string; label: string; icon: LucideIcon; to?: string; perm?: NavLink["perm"]; items?: NavLink[] };

/**
 * The admin console menu, in the order an ISP's day runs: the overview, customers, finance,
 * support, conversations and messages, the network, hotspot sales, marketing, reports, the team,
 * what the ISP pays NetPort, and setup. A section with one destination is a plain link; the rest
 * open into a submenu. Messages are their own section because receipts, outage notices and
 * customer chats are not marketing; Marketing keeps only what grows sales.
 */
export const ADMIN_NAV: NavSection[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard, to: "/admin", perm: "overview.view" },
  {
    id: "customers",
    label: "Customers",
    icon: Users,
    items: [
      { to: "/admin/queue", label: "Find a customer", perm: "customers.search" },
      { to: "/admin/customers", label: "All customers", perm: "customers.view" },
      { to: "/admin/approvals", label: "Approvals", perm: "customers.extend" },
      { to: "/admin/customers/import", label: "Import customers", perm: "customers.import" },
    ],
  },
  {
    id: "finance",
    label: "Finance",
    icon: Wallet,
    items: [
      { to: "/admin/finance", label: "Finance overview", perm: "payments.view" },
      { to: "/admin/payments", label: "Payments", perm: "payments.view" },
      { to: "/admin/invoices", label: "Invoices & quotes", perm: "finance.view" },
      { to: "/admin/expenses", label: "Expenses & VAT", perm: "finance.view" },
      { to: "/admin/plans", label: "Packages", perm: "plans.view" },
      { to: "/admin/compensation", label: "Credits & compensation", perm: SEE_COMPENSATION },
    ],
  },
  {
    id: "support",
    label: "Support",
    icon: LifeBuoy,
    items: [
      { to: "/admin/tickets", label: "Tickets", perm: "tickets.view" },
      { to: "/admin/incidents", label: "Outages", perm: SEE_INCIDENTS },
      { to: "/admin/jobs", label: "Field jobs", perm: SEE_JOBS },
      { to: "/admin/feedback", label: "Reviews & feedback", perm: "feedback.view" },
    ],
  },
  {
    id: "network",
    label: "Network",
    icon: Network,
    items: [
      { to: "/admin/routers", label: "Routers & sites", perm: "network.view" },
      { to: "/admin/devices", label: "Customer devices", perm: "network.view" },
      { to: "/admin/network-map", label: "Network & fibre map", perm: "network.view" },
      { to: "/admin/equipment", label: "Equipment", perm: "equipment.view" },
      { to: "/admin/router-updates", label: "Router updates", perm: "network.view" },
    ],
  },
  {
    id: "hotspot",
    label: "Hotspot",
    icon: Wifi,
    items: [
      { to: "/admin/wifi-vouchers", label: "Voucher batches", perm: "access_codes.view" },
      { to: "/admin/resellers", label: "Agents", perm: "resellers.view" },
      { to: "/admin/resellers/sales", label: "Agent sales", perm: "resellers.view" },
      { to: "/admin/portal", label: "Login page design", perm: "portal.manage" },
    ],
  },
  {
    id: "messages",
    label: "Messages",
    icon: MessagesSquare,
    items: [
      { to: "/admin/inbox", label: "Inbox", perm: "inbox.view" },
      { to: "/admin/broadcasts", label: "Send a message", perm: "broadcasts.send" },
      { to: "/admin/templates", label: "Message templates", perm: ["templates.manage", "broadcasts.send"] },
    ],
  },
  {
    id: "marketing",
    label: "Marketing",
    icon: Megaphone,
    items: [
      { to: "/admin/campaigns", label: "Campaigns", perm: "campaigns.view" },
      { to: "/admin/vouchers", label: "Promo codes", perm: "vouchers.view" },
      { to: "/admin/referrals", label: "Referrals", perm: "referrals.view" },
    ],
  },
  {
    id: "reports",
    label: "Reports",
    icon: BarChart3,
    items: [
      { to: "/admin/analytics", label: "Business", perm: "analytics.view" },
      { to: "/admin/analytics/team", label: "Team performance", perm: "analytics.view" },
      { to: "/admin/compliance", label: "Regulator report", perm: "compliance.export" },
    ],
  },
  {
    id: "team",
    label: "Team",
    icon: UserCog,
    items: [
      { to: "/admin/staff", label: "Staff", perm: "staff.view" },
      { to: "/admin/roles", label: "Roles & permissions", perm: "roles.manage" },
      { to: "/admin/audit", label: "Activity log", perm: "audit.view" },
    ],
  },
  {
    id: "billing",
    label: "Billing",
    icon: Receipt,
    items: [
      { to: "/admin/billing", label: "Plan & payments", perm: "billing.manage" },
      { to: "/admin/billing/sms", label: "SMS credits", perm: "billing.manage" },
    ],
  },
  {
    id: "setup",
    label: "Settings",
    icon: Settings,
    items: [
      { to: "/admin/settings", label: "Business settings", perm: "settings.manage" },
      { to: "/admin/assistant", label: "AI assistant & WhatsApp", perm: "assistant.manage" },
      { to: "/admin/developers", label: "Developers (API)", perm: "developers.manage" },
      { to: "/admin/security", label: "Your sign-in" },
      { to: "/admin/docs", label: "Help & guides" },
    ],
  },
];

/**
 * The one link to highlight for a page: exact or parent-path matches, longest first, so
 * /admin/resellers/sales lights "Agent sales" and /admin/customers/123 lights "All customers".
 */
export function activeLink(pathname: string, links: NavLink[]): NavLink | undefined {
  return links
    .filter((l) => pathname === l.to || (l.to !== "/admin" && pathname.startsWith(`${l.to}/`)))
    .sort((a, b) => b.to.length - a.to.length)[0];
}
