/**
 * RBAC catalogue + preset role bundles.
 * Mirror of `permissions` seed table and `staff_roles` is_preset rows (backend/src/common/permissions.ts).
 *
 * Permission codes use `module.action`. Keep them stable — they are the
 * contract between UI gating and server-side guards. Modules follow the console menu, so the
 * roles page reads in the same order as the sidebar. "See" codes are read only; "Change" codes edit.
 */

export type PermissionCode =
  | "overview.view"
  | "customers.search"
  | "customers.view"
  | "customers.edit"
  | "customers.suspend"
  | "customers.import"
  | "customers.extend"
  | "customers.location"
  | "customers.bulk"
  | "requests.manage"
  | "credentials.reveal"
  | "plans.view"
  | "plans.manage"
  | "billing.manage"
  | "payments.view"
  | "payments.refund"
  | "payments.approve"
  | "payments.export"
  | "payments.import"
  | "finance.view"
  | "invoices.manage"
  | "expenses.manage"
  | "tax.view"
  | "tax.manage"
  | "tickets.view"
  | "tickets.respond"
  | "tickets.resolve"
  | "network.view"
  | "network.manage"
  | "network.incidents"
  | "network.updates"
  | "equipment.view"
  | "equipment.manage"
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
  | "messages.view"
  | "messages.resend"
  | "messages.wallet"
  | "messages.gateways"
  | "broadcasts.send"
  | "templates.manage"
  | "analytics.view"
  | "settings.brand"
  | "settings.payments"
  | "settings.app"
  | "settings.messages"
  | "settings.rules"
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
  | "portal.manage"
  | "inbox.view"
  | "inbox.reply"
  | "assistant.manage"
  | "developers.manage";

export type PermissionModule =
  | "overview"
  | "customers"
  | "finance"
  | "support"
  | "messages"
  | "network"
  | "hotspot"
  | "marketing"
  | "reports"
  | "team"
  | "settings";

export interface PermissionDef {
  code: PermissionCode;
  module: PermissionModule;
  label: string;
  description: string;
}

export const PERMISSIONS: PermissionDef[] = [
  // Overview
  { code: "overview.view",        module: "overview",  label: "See the Overview page", description: "Open the Overview home page. Each card on it still needs its own permission (payments, network, tickets…)." },
  // Customers
  { code: "customers.search",     module: "customers", label: "Find a customer",       description: "Search by name, phone, account number, MAC, IP or M-Pesa code and open the customer found. Can't browse the full list." },
  { code: "customers.view",       module: "customers", label: "See all customers",     description: "Browse and filter the whole customer list, and lists like “paid but not online”. Includes Find a customer." },
  { code: "customers.edit",       module: "customers", label: "Change customer details", description: "Update profile details, contact info and packages." },
  { code: "customers.suspend",    module: "customers", label: "Suspend / reactivate",  description: "Change a customer's account status." },
  { code: "customers.location",   module: "customers", label: "See home locations",    description: "See where customers live on the map and on their page, with directions. Without it, staff still see a home while they're assigned a job or ticket for that customer." },
  { code: "customers.extend",     module: "customers", label: "Give extra time",       description: "Extend a customer's service up to the role's limit; more needs a second person's approval." },
  { code: "customers.import",     module: "customers", label: "Import customers",      description: "Bulk-import customers and history from another system, and undo an import." },
  { code: "customers.bulk", module: "customers", label: "Change many customers at once", description: "Change the package, area or expiry date of up to 500 customers, suspend or reactivate them, or send them a message, after a preview." },
  { code: "requests.manage", module: "customers", label: "Manage new requests and moves", description: "Work on people who want internet and on customers who move: add, call, mark covered or not, book the visit and close." },
  // Finance
  { code: "payments.view",        module: "finance",   label: "See payments",          description: "Browse the payment ledger and the Finance page." },
  { code: "payments.approve",     module: "finance",   label: "Approve manual payments", description: "Mark manual / bank payments as received and match unmatched ones." },
  { code: "payments.refund",      module: "finance",   label: "Refund payments",       description: "Issue refunds on completed payments." },
  { code: "payments.export",      module: "finance",   label: "Export payments",       description: "Download CSV / PDF payment reports." },
  { code: "payments.import", module: "finance", label: "Import statements", description: "Upload an M-Pesa or bank statement, check the preview and credit the payments in it." },
  { code: "finance.view",         module: "finance",   label: "See revenue figures",   description: "Revenue, churn and MRR figures, expenses, VAT and what you owe NetPort." },
  { code: "invoices.manage",      module: "finance",   label: "Write invoices and quotes", description: "Create, edit, send and mark paid the invoices and quotes you write yourself (installation, equipment, corporate links)." },
  { code: "expenses.manage",      module: "finance",   label: "Record expenses",       description: "Add, edit and remove business expenses. Seeing them needs See revenue figures." },
  { code: "tax.view", module: "finance", label: "See tax invoices", description: "Tax invoices sent to KRA, their state, and the file for the accountant." },
  { code: "tax.manage", module: "finance", label: "Manage tax invoices", description: "Set up tax invoices, choose tax codes, send refused ones again and switch sending on or off." },
  { code: "plans.view",           module: "finance",   label: "See packages",          description: "Browse the package catalogue and prices." },
  { code: "plans.manage",         module: "finance",   label: "Change packages",       description: "Create, edit and retire packages." },
  { code: "compensation.manage",  module: "finance",   label: "Plan compensation",     description: "Choose who gets extra time or credit after an outage or as goodwill, preview the cost and ask for approval." },
  { code: "compensation.approve", module: "finance",   label: "Approve compensation",  description: "Approve or reject compensation someone else planned. Nobody approves their own." },
  // Support
  { code: "tickets.view",         module: "support",   label: "See tickets",           description: "See the whole ticket queue." },
  { code: "tickets.respond",      module: "support",   label: "Reply to tickets",      description: "Add replies, notes and updates." },
  { code: "tickets.resolve",      module: "support",   label: "Close tickets",         description: "Close and reopen tickets." },
  { code: "network.incidents",    module: "support",   label: "Handle outages",        description: "Declare, confirm and resolve outages, set the ETA and the message customers see, notify affected customers and page technicians." },
  { code: "jobs.view",            module: "support",   label: "See field jobs",        description: "See installs, repairs and outage tasks, who has them and when." },
  { code: "jobs.manage",          module: "support",   label: "Plan field jobs",       description: "Create, assign, schedule and cancel field jobs." },
  { code: "jobs.work",            module: "support",   label: "Do field jobs",         description: "Work on jobs assigned to you: on the way, arrived, checklist, photos, customer sign-off." },
  { code: "feedback.view",        module: "support",   label: "See reviews & feedback", description: "Browse CSAT/NPS responses and dashboards." },
  { code: "feedback.request",     module: "support",   label: "Ask for feedback",      description: "Send manual feedback requests." },
  // Messages
  { code: "inbox.view",           module: "messages",  label: "See the chat inbox",    description: "Read WhatsApp and in-app conversations, including what the assistant did." },
  { code: "inbox.reply",          module: "messages",  label: "Answer chats",          description: "Take over a conversation from the assistant, reply, hand it back and close it." },
  { code: "messages.view", module: "messages", label: "See sent messages", description: "See every SMS and email sent, what it cost and whether it arrived. Phone numbers are partly hidden." },
  { code: "messages.resend", module: "messages", label: "Resend messages", description: "Send a message that did not arrive again. It uses the message balance. Includes See sent messages." },
  { code: "messages.wallet", module: "messages", label: "See message balance and top up", description: "See the message balance, top-ups and charges, pay NetPort for more, and choose when to be warned that it runs low." },
  { code: "messages.gateways", module: "messages", label: "Change SMS gateway", description: "Connect your own SMS gateway and set the sender name." },
  { code: "broadcasts.send",      module: "messages",  label: "Send messages",         description: "Send SMS / announcements to groups of customers, and renewal reminders." },
  { code: "templates.manage",     module: "messages",  label: "Change message templates", description: "Create and edit the receipt, reminder and outage message templates." },
  // Network
  { code: "network.view",         module: "network",   label: "See the network",       description: "Routers and sites, customer devices, the network map and router updates. Read only." },
  { code: "network.manage",       module: "network",   label: "Change the network",    description: "Reboot routers, change Wi-Fi passwords, edit router links and draw on the network map." },
  { code: "network.updates",      module: "network",   label: "Update routers",        description: "Schedule RouterOS updates (canary first, in the maintenance window) and stop them." },
  { code: "equipment.view",       module: "network",   label: "See equipment",         description: "See the equipment list: routers, ONTs and spares, where they are and who has them." },
  { code: "equipment.manage",     module: "network",   label: "Change equipment",      description: "Add, edit, assign and remove equipment. Includes See equipment." },
  { code: "credentials.reveal",   module: "network",   label: "See PPPoE/hotspot passwords", description: "Reveal a service password (asks for your second factor and a reason; every reveal is logged)." },
  // Hotspot
  { code: "access_codes.view",    module: "hotspot",   label: "See voucher batches",   description: "See Wi-Fi voucher batches, stock and redemptions (not the codes)." },
  { code: "access_codes.manage",  module: "hotspot",   label: "Change voucher batches", description: "Generate, print, export, sell and void Wi-Fi vouchers." },
  { code: "resellers.view",       module: "hotspot",   label: "See agents",            description: "See agents, their wallets, stock and sales." },
  { code: "resellers.manage",     module: "hotspot",   label: "Change agents",         description: "Add agents, set prices and credit, top up or pay out wallets." },
  { code: "portal.manage",        module: "hotspot",   label: "Design the login page", description: "Change the hotspot login page customers see, and which routers use which design." },
  // Marketing
  { code: "campaigns.view",       module: "marketing", label: "See campaigns",         description: "Read the campaign list and results." },
  { code: "campaigns.manage",     module: "marketing", label: "Change campaigns",      description: "Create and schedule campaigns." },
  { code: "vouchers.view",        module: "marketing", label: "See promo codes",       description: "Browse promo codes and redemptions." },
  { code: "vouchers.manage",      module: "marketing", label: "Change promo codes",    description: "Create, assign and disable promo codes." },
  { code: "referrals.view",       module: "marketing", label: "See referrals",         description: "See the referral leaderboard and activity." },
  { code: "referrals.manage",     module: "marketing", label: "Change referrals",      description: "Configure referral programmes and rewards." },
  // Reports
  { code: "analytics.view",       module: "reports",   label: "See reports",           description: "Business and team performance reports." },
  { code: "compliance.export",    module: "reports",   label: "Regulator report",      description: "Download the monthly outage, complaint and compensation report for the regulator." },
  // Team
  { code: "staff.view",           module: "team",      label: "See staff",             description: "See the team directory." },
  { code: "staff.manage",         module: "team",      label: "Change staff",          description: "Invite, suspend and assign roles to staff." },
  { code: "roles.manage",         module: "team",      label: "Change roles",          description: "Create roles and edit their permissions." },
  { code: "audit.view",           module: "team",      label: "See the activity log",  description: "Inspect who did what." },
  // Settings
  { code: "settings.brand", module: "settings", label: "Business and brand", description: "Name, logo, colours, fonts and support contacts." },
  { code: "settings.payments", module: "settings", label: "Payment accounts", description: "M-Pesa, Paystack and bank accounts, where payments go, missed payments and VAT." },
  { code: "settings.app", module: "settings", label: "Customer app", description: "How customers sign in, what the app offers, website, Android app, domain, status page and policies." },
  { code: "settings.messages", module: "settings", label: "Automatic messages", description: "Which messages go out, renewal reminders, the sender name and SMS gateways." },
  { code: "settings.rules", module: "settings", label: "Service rules", description: "New customers, package changes, extra fields, ticket and outage rules, connecting routers, NetPort support visits and legal holds." },
  { code: "billing.manage",       module: "settings",  label: "Pay NetPort",           description: "See and pay your NetPort plan invoices, change plan and top up the message balance." },
  { code: "assistant.manage",     module: "settings",  label: "Set up the assistant",  description: "Turn the support assistant on, choose its quality tier and spending caps, and connect WhatsApp." },
  { code: "developers.manage",    module: "settings",  label: "Manage API keys and webhooks", description: "Create and revoke API keys and webhook endpoints that let other systems read and change your data." },
];

export const ALL_PERMISSION_CODES: PermissionCode[] = PERMISSIONS.map((p) => p.code);

/** Codes that come with another (mirrors IMPLIED_PERMISSIONS on the API, which applies it). */
export const IMPLIED_PERMISSIONS: Partial<Record<PermissionCode, PermissionCode[]>> = {
  "customers.view": ["customers.search"],
  "equipment.manage": ["equipment.view"],
  "messages.resend": ["messages.view"],
  "tax.manage": ["tax.view"],
};

/** One per tab of Business settings. */
export const SETTINGS_PARTS: PermissionCode[] = ["settings.brand", "settings.payments", "settings.app", "settings.messages", "settings.rules"];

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
    description: "Front-line agents answering customers: tickets, chats and short goodwill extensions.",
    permissions: [
      "overview.view",
      "customers.view", "customers.extend", "customers.location", "requests.manage",
      "plans.view",
      "tickets.view", "tickets.respond", "tickets.resolve",
      "inbox.view", "inbox.reply", "messages.view", "messages.resend",
      "feedback.view", "feedback.request",
      "compensation.manage", "jobs.view",
      "vouchers.view",
    ],
  },
  {
    slug: "accounting",
    name: "Accounting",
    description: "Finance team: payments, refunds, reconciliation and paying NetPort. Finds customers by search only.",
    permissions: [
      "overview.view",
      "customers.search",
      "plans.view",
      "payments.view", "payments.refund", "payments.approve", "payments.export", "payments.import",
      "messages.view", "messages.wallet",
      "finance.view",
      "invoices.manage",
      "expenses.manage",
      "tax.view", "tax.manage",
      "compensation.approve", "compliance.export",
      "billing.manage",
      "analytics.view",
      "resellers.view", "access_codes.view",
    ],
  },
  {
    slug: "marketing",
    name: "Marketing",
    description: "Growth team: campaigns, promo codes, referrals, messages and the hotspot login page.",
    permissions: [
      "overview.view",
      "customers.view",
      "campaigns.view", "campaigns.manage",
      "vouchers.view", "vouchers.manage",
      "referrals.view", "referrals.manage",
      "messages.view", "messages.resend",
      "broadcasts.send", "templates.manage",
      "feedback.view", "analytics.view",
      "resellers.view", "resellers.manage",
      "access_codes.view", "access_codes.manage",
      "portal.manage",
    ],
  },
  {
    slug: "tech_support",
    name: "Technical Support",
    description: "Network engineers: routers, outages, equipment and field jobs. Finds customers by search only.",
    permissions: [
      "overview.view",
      "customers.search", "customers.location",
      "tickets.view", "tickets.respond", "tickets.resolve",
      "inbox.view",
      "network.view", "network.manage", "network.incidents", "network.updates",
      "credentials.reveal",
      "equipment.view", "equipment.manage",
      "jobs.view", "jobs.work",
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
  overview: "Overview",
  customers: "Customers",
  finance: "Finance",
  support: "Support",
  messages: "Messages",
  network: "Network",
  hotspot: "Hotspot",
  marketing: "Marketing",
  reports: "Reports",
  team: "Team",
  settings: "Settings",
};
