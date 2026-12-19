/**
 * RBAC catalogue + preset role bundles.
 * Mirror of `permissions` seed table and `staff_roles` is_preset rows.
 *
 * Permission codes use `module.action`. Keep them stable — they are the
 * contract between UI gating and server-side guards.
 */

export type PermissionCode =
  | "customers.view"
  | "customers.edit"
  | "customers.suspend"
  | "customers.import"
  | "customers.extend"
  | "credentials.reveal"
  | "plans.view"
  | "plans.manage"
  | "payments.view"
  | "payments.refund"
  | "payments.approve"
  | "payments.export"
  | "finance.view"
  | "tickets.view"
  | "tickets.respond"
  | "tickets.resolve"
  | "network.view"
  | "network.manage"
  | "network.incidents"
  | "network.updates"
  | "jobs.view"
  | "jobs.manage"
  | "jobs.work"
  | "compensation.manage"
  | "compensation.approve"
  | "compliance.export"
  | "campaigns.view"
  | "campaigns.manage"
  | "vouchers.view"
  | "vouchers.manage"
  | "broadcasts.send"
  | "analytics.view"
  | "settings.manage"
  | "staff.view"
  | "staff.manage"
  | "roles.manage"
  | "audit.view"
  | "feedback.view"
  | "feedback.request"
  | "referrals.view"
  | "referrals.manage"
  | "resellers.view"
  | "resellers.manage"
  | "access_codes.view"
  | "access_codes.manage"
  | "inbox.view"
  | "inbox.reply"
  | "assistant.manage";

export type PermissionModule =
  | "customers"
  | "plans"
  | "finance"
  | "support"
  | "network"
  | "marketing"
  | "sales"
  | "system";

export interface PermissionDef {
  code: PermissionCode;
  module: PermissionModule;
  label: string;
  description: string;
}

export const PERMISSIONS: PermissionDef[] = [
  // Customers
  { code: "customers.view",     module: "customers", label: "View customers",      description: "See customer directory and profiles." },
  { code: "customers.edit",     module: "customers", label: "Edit customers",      description: "Update profile details and contact info." },
  { code: "customers.import",   module: "customers", label: "Import customers",    description: "Bulk-import customers and history from another system, and undo an import." },
  { code: "customers.suspend",  module: "customers", label: "Suspend / reactivate", description: "Change account status." },
  { code: "customers.extend",   module: "customers", label: "Give extra time",     description: "Extend a customer's service up to the role's limit; more needs a second person's approval." },
  // Plans
  { code: "plans.view",         module: "plans",     label: "View plans",          description: "Browse package catalogue." },
  { code: "plans.manage",       module: "plans",     label: "Manage plans",        description: "Create, edit, and retire plans." },
  // Finance
  { code: "payments.view",      module: "finance",   label: "View payments",       description: "Browse the payment ledger." },
  { code: "payments.refund",    module: "finance",   label: "Refund payments",     description: "Issue refunds on completed payments." },
  { code: "payments.approve",   module: "finance",   label: "Approve manual",      description: "Mark manual / bank payments as received." },
  { code: "payments.export",    module: "finance",   label: "Export ledger",       description: "Download CSV / PDF reports." },
  { code: "finance.view",       module: "finance",   label: "Finance dashboard",   description: "Revenue, churn, MRR insights." },
  // Support
  { code: "tickets.view",       module: "support",   label: "View tickets",        description: "See the ticket queue." },
  { code: "tickets.respond",    module: "support",   label: "Respond to tickets",  description: "Add comments and updates." },
  { code: "tickets.resolve",    module: "support",   label: "Resolve tickets",     description: "Close and reopen tickets." },
  // Network
  { code: "network.view",       module: "network",   label: "View network",        description: "Routers, NAS devices and command history." },
  { code: "network.manage",     module: "network",   label: "Manage network",      description: "Change Wi-Fi passwords, reboot routers, edit router links." },
  { code: "network.incidents",  module: "network",   label: "Handle incidents",    description: "Declare, confirm and resolve outages, set the ETA and the message customers see, notify affected customers and page technicians." },
  { code: "network.updates",    module: "network",   label: "Update routers",      description: "Schedule RouterOS updates (canary first, in the maintenance window) and stop them." },
  { code: "jobs.view",          module: "support",   label: "See field jobs",      description: "See installs, repairs and outage tasks, who has them and when." },
  { code: "jobs.manage",        module: "support",   label: "Plan field jobs",     description: "Create, assign, schedule and cancel field jobs." },
  { code: "jobs.work",          module: "support",   label: "Do field jobs",       description: "Work on jobs assigned to you: on the way, arrived, checklist, photos, customer sign-off." },
  { code: "compensation.manage", module: "customers", label: "Plan compensation",  description: "Choose who gets extra time or credit after an outage or as goodwill, preview the cost and ask for approval." },
  { code: "compensation.approve", module: "finance",  label: "Approve compensation", description: "Approve or reject compensation someone else planned. Nobody approves their own." },
  { code: "compliance.export",  module: "finance",   label: "Compliance report",   description: "Download the monthly outage, complaint and compensation report for the regulator." },
  { code: "credentials.reveal", module: "network",   label: "See PPPoE/hotspot passwords", description: "Reveal a service password (asks for your second factor and a reason; every reveal is logged)." },
  // Marketing
  { code: "campaigns.view",     module: "marketing", label: "View campaigns",      description: "Read campaign list and analytics." },
  { code: "campaigns.manage",   module: "marketing", label: "Manage campaigns",    description: "Create and schedule campaigns." },
  { code: "vouchers.view",      module: "marketing", label: "View vouchers",       description: "Browse voucher catalogue and redemptions." },
  { code: "vouchers.manage",    module: "marketing", label: "Manage vouchers",     description: "Create, assign, and disable vouchers." },
  { code: "broadcasts.send",    module: "marketing", label: "Send broadcasts",     description: "Push announcements to segments." },
  { code: "analytics.view",     module: "marketing", label: "View analytics",      description: "Operational and growth dashboards." },
  // System
  { code: "settings.manage",    module: "system",    label: "Manage settings",     description: "Branding, providers, integrations." },
  { code: "staff.view",         module: "system",    label: "View staff",          description: "See team directory." },
  { code: "staff.manage",       module: "system",    label: "Manage staff",        description: "Invite, suspend, assign roles." },
  { code: "roles.manage",       module: "system",    label: "Manage roles",        description: "Create roles and edit permissions." },
  { code: "audit.view",         module: "system",    label: "View audit log",      description: "Inspect privileged actions." },
  // Feedback (support module)
  { code: "feedback.view",      module: "support",   label: "View feedback",       description: "Browse CSAT/NPS responses and dashboards." },
  { code: "feedback.request",   module: "support",   label: "Request feedback",    description: "Send manual feedback requests." },
  // Referrals (marketing module)
  { code: "referrals.view",     module: "marketing", label: "View referrals",      description: "See referral leaderboard and activity." },
  { code: "referrals.manage",   module: "marketing", label: "Manage referrals",    description: "Configure programs and rewards." },
  // Sales: resellers and Wi-Fi vouchers
  { code: "resellers.view",     module: "sales", label: "View resellers",        description: "See resellers, their wallets, stock and sales." },
  { code: "resellers.manage",   module: "sales", label: "Manage resellers",      description: "Add resellers, set prices and credit, top up or pay out wallets." },
  { code: "access_codes.view",  module: "sales", label: "View Wi-Fi vouchers",   description: "See voucher batches, stock and redemptions (not the codes)." },
  { code: "access_codes.manage",module: "sales", label: "Manage Wi-Fi vouchers", description: "Generate, print, export, sell and void Wi-Fi access vouchers." },
  { code: "inbox.view",         module: "support",  label: "See the chat inbox",  description: "Read WhatsApp and in-app conversations, including what the assistant did." },
  { code: "inbox.reply",        module: "support",  label: "Answer chats",        description: "Take over a conversation from the assistant, reply, hand it back and close it." },
  { code: "assistant.manage",   module: "system",   label: "Set up the assistant", description: "Turn the support assistant on, choose its quality tier and spending caps, and connect WhatsApp." },
];

export const ALL_PERMISSION_CODES: PermissionCode[] = PERMISSIONS.map((p) => p.code);

export type PresetRoleSlug =
  | "super_admin"
  | "customer_service"
  | "accounting"
  | "marketing"
  | "tech_support";

export interface PresetRoleDef {
  slug: PresetRoleSlug;
  name: string;
  description: string;
  permissions: PermissionCode[];
}

export const PRESET_ROLES: PresetRoleDef[] = [
  {
    slug: "super_admin",
    name: "Super Admin",
    description: "Full access to everything. Reserved for owners.",
    permissions: ALL_PERMISSION_CODES,
  },
  {
    slug: "customer_service",
    name: "Customer Service",
    description: "Front-line agents handling tickets and customer queries.",
    permissions: [
      "customers.view", "customers.extend",
      "tickets.view", "tickets.respond", "tickets.resolve",
      "vouchers.view",
      "feedback.view", "feedback.request",
      "compensation.manage", "jobs.view",
      "inbox.view", "inbox.reply",
    ],
  },
  {
    slug: "accounting",
    name: "Accounting",
    description: "Finance team handling reconciliation and refunds.",
    permissions: [
      "customers.view",
      "payments.view", "payments.refund", "payments.approve", "payments.export",
      "finance.view", "analytics.view",
      "resellers.view", "access_codes.view",
      "compensation.approve", "compliance.export",
    ],
  },
  {
    slug: "marketing",
    name: "Marketing",
    description: "Growth team running campaigns and vouchers.",
    permissions: [
      "customers.view",
      "campaigns.view", "campaigns.manage",
      "vouchers.view", "vouchers.manage",
      "broadcasts.send", "analytics.view",
      "referrals.view", "referrals.manage",
      "feedback.view",
      "resellers.view", "resellers.manage",
      "access_codes.view", "access_codes.manage",
    ],
  },
  {
    slug: "tech_support",
    name: "Technical Support",
    description: "Network engineers handling outages and router issues.",
    permissions: [
      "customers.view",
      "tickets.view", "tickets.respond", "tickets.resolve",
      "network.view", "network.manage", "network.incidents", "credentials.reveal",
      "jobs.view", "jobs.work", "network.updates",
      "inbox.view",
    ],
  },
];

export const PERMISSIONS_BY_MODULE = PERMISSIONS.reduce<Record<PermissionModule, PermissionDef[]>>(
  (acc, p) => {
    (acc[p.module] ||= []).push(p);
    return acc;
  },
  {} as Record<PermissionModule, PermissionDef[]>,
);

export const MODULE_LABELS: Record<PermissionModule, string> = {
  customers: "Customers",
  plans: "Plans",
  finance: "Finance",
  support: "Support",
  network: "Network",
  marketing: "Marketing",
  sales: "Sales & resellers",
  system: "System",
};
