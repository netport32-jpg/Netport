import type { TicketPriority, TicketTemplateField } from '../database/schema';

/** Default smart-ticket catalogue provisioned for every new ISP (mirror of src/lib/ticket-templates.ts). */
export interface DefaultCategory {
  slug: string;
  name: string;
  description: string;
  icon: string;
  defaultPriority: TicketPriority;
  slaHours: number;
  subjectTemplate: string;
  instructions?: string;
  fields: TicketTemplateField[];
}

const f = (
  key: string,
  label: string,
  type: TicketTemplateField['type'],
  required = true,
  extra: Partial<TicketTemplateField> = {},
): TicketTemplateField => ({ key, label, type, required, ...extra });

export const DEFAULT_TICKET_CATEGORIES: DefaultCategory[] = [
  {
    slug: 'relocation',
    name: 'Relocation request',
    description: 'Move your service to a new address.',
    icon: 'Truck',
    defaultPriority: 'normal',
    slaHours: 48,
    subjectTemplate: 'Relocation request — {newAddress}',
    instructions: 'Provide as much detail about the new location as possible. A technician will visit to confirm coverage.',
    fields: [
      f('currentAddress', 'Current address', 'text', true, { placeholder: 'House 12, Riverside Drive' }),
      f('newAddress', 'New address', 'text', true, { placeholder: 'Apt 4B, Kilimani' }),
      f('preferredDate', 'Preferred move date', 'date', true),
      f('notes', 'Notes for the technician', 'textarea', false, { placeholder: 'Best access, key collection, etc.' }),
    ],
  },
  {
    slug: 'outage',
    name: 'Network outage',
    description: 'Report an internet outage in your area.',
    icon: 'WifiOff',
    defaultPriority: 'high',
    slaHours: 4,
    subjectTemplate: 'Outage in {area} — started {startedAt}',
    instructions: "If multiple neighbours are affected, mention it — we may already be working on a fix.",
    fields: [
      f('area', 'Area / estate', 'text', true, { placeholder: 'Kileleshwa' }),
      f('startedAt', 'When did it start?', 'text', true, { placeholder: 'About 30 minutes ago' }),
      f('affectsOthers', 'Are neighbours affected?', 'select', true, { options: ['Not sure', 'Yes', 'No'] }),
      f('symptoms', "What you've tried", 'textarea', false, { placeholder: 'Restarted router, tried different device…' }),
    ],
  },
  {
    slug: 'slow_internet',
    name: 'Slow internet',
    description: 'Internet works but is slower than expected.',
    icon: 'Gauge',
    defaultPriority: 'normal',
    slaHours: 12,
    subjectTemplate: 'Slow speeds — {speedTestResult}',
    fields: [
      f('speedTestResult', 'Latest speed test', 'text', true, { placeholder: '8 Mbps down / 2 Mbps up' }),
      f('affectedDevices', 'Affected devices', 'text', true, { placeholder: 'All devices / just my laptop' }),
      f('worstTime', 'When is it worst?', 'select', true, { options: ['All day', 'Mornings', 'Evenings', 'Weekends'] }),
      f('description', 'Anything else?', 'textarea', false),
    ],
  },
  {
    slug: 'payment_issue',
    name: 'Payment issue',
    description: "Payment didn't reflect or you were charged twice.",
    icon: 'CreditCard',
    defaultPriority: 'high',
    slaHours: 8,
    subjectTemplate: 'Payment issue — Ref {transactionRef}',
    fields: [
      f('transactionRef', 'Transaction reference', 'text', true, { placeholder: 'M-Pesa confirmation, e.g. SFK1A2B3C4' }),
      f('amount', 'Amount paid (KES)', 'number', true),
      f('paidAt', 'Date of payment', 'date', true),
      f('description', 'What went wrong?', 'textarea', true),
    ],
  },
  {
    slug: 'installation',
    name: 'New installation inquiry',
    description: 'Get connected at your home or office.',
    icon: 'Home',
    defaultPriority: 'normal',
    slaHours: 24,
    subjectTemplate: 'Installation inquiry — {address}',
    fields: [
      f('address', 'Installation address', 'text', true),
      f('propertyType', 'Property type', 'select', true, { options: ['Apartment', 'Standalone house', 'Office', 'Other'] }),
      f('preferredCallback', 'Best time to reach you', 'text', false, { placeholder: 'Tomorrow morning' }),
    ],
  },
  {
    slug: 'upgrade',
    name: 'Upgrade plan',
    description: 'Move to a faster package.',
    icon: 'ArrowUp',
    defaultPriority: 'low',
    slaHours: 24,
    subjectTemplate: 'Upgrade request — to {targetPlan}',
    fields: [
      f('targetPlan', 'Upgrade to', 'text', true),
      f('reason', 'Why are you upgrading?', 'select', false, {
        options: ['Need more speed', 'More devices', 'Streaming/gaming', 'Work from home', 'Other'],
      }),
      f('description', 'Anything else?', 'textarea', false),
    ],
  },
  {
    slug: 'downgrade',
    name: 'Downgrade plan',
    description: 'Switch to a smaller package.',
    icon: 'ArrowDown',
    defaultPriority: 'low',
    slaHours: 24,
    subjectTemplate: 'Downgrade request — to {targetPlan}',
    fields: [f('targetPlan', 'Downgrade to', 'text', true), f('reason', 'Why are you downgrading?', 'textarea', false)],
  },
  {
    slug: 'router',
    name: 'Router issue',
    description: 'Hardware or wifi setup problem.',
    icon: 'Router',
    defaultPriority: 'normal',
    slaHours: 12,
    subjectTemplate: 'Router issue — {issueType}',
    fields: [
      f('issueType', 'Type of issue', 'select', true, {
        options: ["Won't turn on", 'No wifi signal', 'Wifi password reset', 'Replace router', 'Other'],
      }),
      f('ledStatus', 'Lights on the router', 'text', false, { placeholder: 'e.g. red blinking, all off' }),
      f('description', 'Describe the issue', 'textarea', true),
    ],
  },
  {
    slug: 'billing',
    name: 'Billing question',
    description: 'Invoice, receipt, or balance question.',
    icon: 'Receipt',
    defaultPriority: 'low',
    slaHours: 24,
    subjectTemplate: 'Billing question',
    fields: [
      f('topic', "What's it about?", 'select', true, {
        options: ['Invoice copy', 'Receipt', 'Refund', 'Balance', 'Tax certificate', 'Other'],
      }),
      f('description', 'Tell us more', 'textarea', true),
    ],
  },
  {
    slug: 'general',
    name: 'General support',
    description: 'Anything else we can help with.',
    icon: 'MessageCircle',
    defaultPriority: 'normal',
    slaHours: 24,
    subjectTemplate: '{subject}',
    fields: [
      f('subject', 'Subject', 'text', true, { placeholder: 'How can we help?' }),
      f('description', 'Describe your request', 'textarea', true),
    ],
  },
];

export function renderSubject(template: string, data: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => data[k] || '').trim();
}

export function renderDescription(fields: TicketTemplateField[], data: Record<string, string>): string {
  return fields
    .filter((x) => data[x.key])
    .map((x) => `**${x.label}:** ${data[x.key]}`)
    .join('\n');
}
