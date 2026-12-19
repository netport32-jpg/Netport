/**
 * Smart-ticket category catalogue + dynamic field templates.
 * Mirrors `ticket_categories` + `ticket_templates` seed data.
 *
 * Keeping templates in code (not a CMS) for v1 — they are tightly
 * coupled to validation logic. Admins can override fields once the
 * NestJS backend exposes the templates table.
 */

import type {
  TicketCategory,
  TicketCategorySlug,
  TicketTemplate,
  TicketTemplateField,
} from "./advanced-types";

const ISP_ID = "isp_netport_001";

export interface TicketCategoryWithTemplate extends TicketCategory {
  template: TicketTemplate;
}

const f = (
  key: string,
  label: string,
  type: TicketTemplateField["type"],
  required = true,
  extra: Partial<TicketTemplateField> = {},
): TicketTemplateField => ({ key, label, type, required, ...extra });

export const TICKET_CATEGORIES: TicketCategoryWithTemplate[] = [
  {
    id: "cat_relocation",
    ispId: ISP_ID,
    slug: "relocation",
    name: "Relocation request",
    description: "Move your service to a new address.",
    icon: "Truck",
    defaultPriority: "normal",
    slaHours: 48,
    isActive: true,
    template: {
      id: "tmpl_relocation",
      categoryId: "cat_relocation",
      subjectTemplate: "Relocation request — {newAddress}",
      instructions: "Provide as much detail about the new location as possible. A technician will visit to confirm coverage.",
      fields: [
        f("currentAddress", "Current address", "text", true, { placeholder: "House 12, Riverside Drive" }),
        f("newAddress", "New address", "text", true, { placeholder: "Apt 4B, Kilimani" }),
        f("preferredDate", "Preferred move date", "date", true),
        f("notes", "Notes for the technician", "textarea", false, { placeholder: "Best access, key collection, etc." }),
      ],
    },
  },
  {
    id: "cat_outage",
    ispId: ISP_ID,
    slug: "outage",
    name: "Network outage",
    description: "Report an internet outage in your area.",
    icon: "WifiOff",
    defaultPriority: "high",
    slaHours: 4,
    isActive: true,
    template: {
      id: "tmpl_outage",
      categoryId: "cat_outage",
      subjectTemplate: "Outage in {area} — started {startedAt}",
      instructions: "If multiple neighbours are affected, mention it — we may already be working on a fix.",
      fields: [
        f("area", "Area / estate", "text", true, { placeholder: "Kileleshwa" }),
        f("startedAt", "When did it start?", "text", true, { placeholder: "About 30 minutes ago" }),
        f("affectsOthers", "Are neighbours affected?", "select", true, { options: ["Not sure", "Yes", "No"] }),
        f("symptoms", "What you've tried", "textarea", false, { placeholder: "Restarted router, tried different device…" }),
      ],
    },
  },
  {
    id: "cat_slow",
    ispId: ISP_ID,
    slug: "slow_internet",
    name: "Slow internet",
    description: "Internet works but is slower than expected.",
    icon: "Gauge",
    defaultPriority: "normal",
    slaHours: 12,
    isActive: true,
    template: {
      id: "tmpl_slow",
      categoryId: "cat_slow",
      subjectTemplate: "Slow speeds — {speedTestResult}",
      fields: [
        f("speedTestResult", "Latest speed test", "text", true, { placeholder: "8 Mbps down / 2 Mbps up" }),
        f("affectedDevices", "Affected devices", "text", true, { placeholder: "All devices / just my laptop" }),
        f("worstTime", "When is it worst?", "select", true, { options: ["All day", "Mornings", "Evenings", "Weekends"] }),
        f("description", "Anything else?", "textarea", false),
      ],
    },
  },
  {
    id: "cat_payment",
    ispId: ISP_ID,
    slug: "payment_issue",
    name: "Payment issue",
    description: "Payment didn't reflect or you were charged twice.",
    icon: "CreditCard",
    defaultPriority: "high",
    slaHours: 8,
    isActive: true,
    template: {
      id: "tmpl_payment",
      categoryId: "cat_payment",
      subjectTemplate: "Payment issue — Ref {transactionRef}",
      fields: [
        f("transactionRef", "Transaction reference", "text", true, { placeholder: "MPESA confirmation, e.g. MK1A2B3C4D" }),
        f("amount", "Amount paid (KES)", "number", true),
        f("paidAt", "Date of payment", "date", true),
        f("description", "What went wrong?", "textarea", true),
      ],
    },
  },
  {
    id: "cat_installation",
    ispId: ISP_ID,
    slug: "installation",
    name: "New installation inquiry",
    description: "Get NetPort installed at your home or office.",
    icon: "Home",
    defaultPriority: "normal",
    slaHours: 24,
    isActive: true,
    template: {
      id: "tmpl_installation",
      categoryId: "cat_installation",
      subjectTemplate: "Installation inquiry — {address}",
      fields: [
        f("address", "Installation address", "text", true),
        f("propertyType", "Property type", "select", true, { options: ["Apartment", "Standalone house", "Office", "Other"] }),
        f("preferredPlan", "Preferred plan", "select", false, { options: ["Lite", "Home", "Pro", "Business", "Not sure"] }),
        f("preferredCallback", "Best time to reach you", "text", false, { placeholder: "Tomorrow morning" }),
      ],
    },
  },
  {
    id: "cat_upgrade",
    ispId: ISP_ID,
    slug: "upgrade",
    name: "Upgrade plan",
    description: "Move to a faster package.",
    icon: "ArrowUp",
    defaultPriority: "low",
    slaHours: 24,
    isActive: true,
    template: {
      id: "tmpl_upgrade",
      categoryId: "cat_upgrade",
      subjectTemplate: "Upgrade request — to {targetPlan}",
      fields: [
        f("targetPlan", "Upgrade to", "select", true, { options: ["Home", "Pro", "Business"] }),
        f("reason", "Why are you upgrading?", "select", false, { options: ["Need more speed", "More devices", "Streaming/gaming", "Work from home", "Other"] }),
        f("description", "Anything else?", "textarea", false),
      ],
    },
  },
  {
    id: "cat_downgrade",
    ispId: ISP_ID,
    slug: "downgrade",
    name: "Downgrade plan",
    description: "Switch to a smaller package.",
    icon: "ArrowDown",
    defaultPriority: "low",
    slaHours: 24,
    isActive: true,
    template: {
      id: "tmpl_downgrade",
      categoryId: "cat_downgrade",
      subjectTemplate: "Downgrade request — to {targetPlan}",
      fields: [
        f("targetPlan", "Downgrade to", "select", true, { options: ["Lite", "Home"] }),
        f("reason", "Why are you downgrading?", "textarea", false),
      ],
    },
  },
  {
    id: "cat_router",
    ispId: ISP_ID,
    slug: "router",
    name: "Router issue",
    description: "Hardware or wifi setup problem.",
    icon: "Router",
    defaultPriority: "normal",
    slaHours: 12,
    isActive: true,
    template: {
      id: "tmpl_router",
      categoryId: "cat_router",
      subjectTemplate: "Router issue — {issueType}",
      fields: [
        f("issueType", "Type of issue", "select", true, { options: ["Won't turn on", "No wifi signal", "Wifi password reset", "Replace router", "Other"] }),
        f("ledStatus", "Lights on the router", "text", false, { placeholder: "e.g. red blinking, all off" }),
        f("description", "Describe the issue", "textarea", true),
      ],
    },
  },
  {
    id: "cat_billing",
    ispId: ISP_ID,
    slug: "billing",
    name: "Billing question",
    description: "Invoice, receipt, or balance question.",
    icon: "Receipt",
    defaultPriority: "low",
    slaHours: 24,
    isActive: true,
    template: {
      id: "tmpl_billing",
      categoryId: "cat_billing",
      subjectTemplate: "Billing question",
      fields: [
        f("topic", "What's it about?", "select", true, { options: ["Invoice copy", "Receipt", "Refund", "Balance", "Tax certificate", "Other"] }),
        f("description", "Tell us more", "textarea", true),
      ],
    },
  },
  {
    id: "cat_general",
    ispId: ISP_ID,
    slug: "general",
    name: "General support",
    description: "Anything else we can help with.",
    icon: "MessageCircle",
    defaultPriority: "normal",
    slaHours: 24,
    isActive: true,
    template: {
      id: "tmpl_general",
      categoryId: "cat_general",
      subjectTemplate: "{subject}",
      fields: [
        f("subject", "Subject", "text", true, { placeholder: "How can we help?" }),
        f("description", "Describe your request", "textarea", true),
      ],
    },
  },
];

export function getCategory(slug: TicketCategorySlug): TicketCategoryWithTemplate {
  const c = TICKET_CATEGORIES.find((x) => x.slug === slug);
  if (!c) throw new Error(`Unknown ticket category: ${slug}`);
  return c;
}

/** Render `{key}` placeholders inside the subject template. */
export function renderSubject(template: string, data: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => data[k] || "");
}

/** Pretty-print template data for the description body. */
export function renderDescription(fields: TicketTemplateField[], data: Record<string, string>): string {
  return fields
    .filter((f) => data[f.key])
    .map((f) => `**${f.label}:** ${data[f.key]}`)
    .join("\n");
}
