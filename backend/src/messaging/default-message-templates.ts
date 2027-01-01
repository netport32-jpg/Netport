import type { MessageChannel, MessageEventKey } from '../database/schema';

/** System lifecycle events (one template per channel, seeded). */
export const SYSTEM_MESSAGE_EVENT_KEYS: Exclude<MessageEventKey, 'broadcast'>[] = [
  'payment_success',
  'payment_failed',
  'renewal_reminder_7d',
  'renewal_reminder_5d',
  'renewal_reminder_3d',
  'renewal_reminder_2d',
  'renewal_reminder_1d',
  'expiry_today',
  'expiry_1d_ago',
  'expiry_3d_ago',
  'service_suspended',
  'service_restored',
  'outage',
  'ticket_update',
];

/** All event keys including custom broadcast templates. */
export const MESSAGE_EVENT_KEYS: MessageEventKey[] = [...SYSTEM_MESSAGE_EVENT_KEYS, 'broadcast'];

export const MESSAGE_TEMPLATE_VARS = ['name', 'plan', 'amount', 'account', 'paybill', 'due_date'] as const;
export type MessageTemplateVar = (typeof MESSAGE_TEMPLATE_VARS)[number];

export interface DefaultMessageTemplate {
  eventKey: MessageEventKey;
  channel: MessageChannel;
  body: string;
}

/** Seeded on tenant create. Vars: {{name}} {{plan}} {{amount}} {{account}} {{paybill}} {{due_date}}. */
export const DEFAULT_MESSAGE_TEMPLATES: DefaultMessageTemplate[] = [
  {
    eventKey: 'payment_success',
    channel: 'in_app',
    body: 'Hi {{name}}, we received KES {{amount}} for {{plan}}. Your service is active. Account {{account}}.',
  },
  {
    eventKey: 'payment_success',
    channel: 'sms',
    body: 'Payment received: KES {{amount}} for {{plan}}. Account {{account}}. Thank you.',
  },
  {
    eventKey: 'payment_failed',
    channel: 'in_app',
    body: 'Hi {{name}}, we could not confirm your payment of KES {{amount}}. Try again or pay via Paybill {{paybill}} using account {{account}}.',
  },
  {
    eventKey: 'payment_failed',
    channel: 'sms',
    body: 'Payment not confirmed for {{account}}. Retry STK or pay Paybill {{paybill}} account {{account}}.',
  },
  {
    eventKey: 'renewal_reminder_3d',
    channel: 'in_app',
    body: 'Hi {{name}}, your {{plan}} expires on {{due_date}}. Renew for KES {{amount}} to stay connected. Account {{account}}.',
  },
  {
    eventKey: 'renewal_reminder_3d',
    channel: 'sms',
    body: '{{plan}} expires {{due_date}}. Pay KES {{amount}} (Paybill {{paybill}} / {{account}}) to renew.',
  },
  {
    eventKey: 'renewal_reminder_1d',
    channel: 'in_app',
    body: 'Hi {{name}}, your internet expires tomorrow ({{due_date}}). Pay KES {{amount}} now. Account {{account}}.',
  },
  {
    eventKey: 'renewal_reminder_1d',
    channel: 'sms',
    body: 'Internet expires tomorrow. Pay KES {{amount}} via Paybill {{paybill}} account {{account}}.',
  },
  {
    eventKey: 'expiry_today',
    channel: 'in_app',
    body: 'Hi {{name}}, your {{plan}} expires today. Renew for KES {{amount}} to avoid disconnection. Account {{account}}.',
  },
  {
    eventKey: 'expiry_today',
    channel: 'sms',
    body: '{{plan}} expires today. Pay KES {{amount}} ({{paybill}} / {{account}}) to stay online.',
  },
  {
    eventKey: 'renewal_reminder_7d',
    channel: 'in_app',
    body: 'Hi {{name}}, your {{plan}} ends on {{due_date}}. KES {{amount}} is left to pay to stay connected. Account {{account}}.',
  },
  {
    eventKey: 'renewal_reminder_7d',
    channel: 'sms',
    body: '{{plan}} ends {{due_date}}. Left to pay: KES {{amount}} (Paybill {{paybill}} / {{account}}).',
  },
  {
    eventKey: 'renewal_reminder_5d',
    channel: 'in_app',
    body: 'Hi {{name}}, your {{plan}} ends on {{due_date}}. KES {{amount}} is left to pay to stay connected. Account {{account}}.',
  },
  {
    eventKey: 'renewal_reminder_5d',
    channel: 'sms',
    body: '{{plan}} ends {{due_date}}. Left to pay: KES {{amount}} (Paybill {{paybill}} / {{account}}).',
  },
  {
    eventKey: 'renewal_reminder_2d',
    channel: 'in_app',
    body: 'Hi {{name}}, your {{plan}} ends on {{due_date}}. KES {{amount}} is left to pay to stay connected. Account {{account}}.',
  },
  {
    eventKey: 'renewal_reminder_2d',
    channel: 'sms',
    body: '{{plan}} ends {{due_date}}. Left to pay: KES {{amount}} (Paybill {{paybill}} / {{account}}).',
  },
  {
    eventKey: 'expiry_1d_ago',
    channel: 'in_app',
    body: 'Hi {{name}}, your {{plan}} ended on {{due_date}}. KES {{amount}} is left to pay to get back online. Account {{account}}.',
  },
  {
    eventKey: 'expiry_1d_ago',
    channel: 'sms',
    body: '{{plan}} ended {{due_date}}. Left to pay to get back online: KES {{amount}} (Paybill {{paybill}} / {{account}}).',
  },
  {
    eventKey: 'expiry_3d_ago',
    channel: 'in_app',
    body: 'Hi {{name}}, your {{plan}} ended on {{due_date}}. KES {{amount}} is left to pay to get back online. Account {{account}}.',
  },
  {
    eventKey: 'expiry_3d_ago',
    channel: 'sms',
    body: '{{plan}} ended {{due_date}}. Left to pay to get back online: KES {{amount}} (Paybill {{paybill}} / {{account}}).',
  },
  {
    eventKey: 'service_suspended',
    channel: 'in_app',
    body: 'Hi {{name}}, your service has been suspended. Renew {{plan}} for KES {{amount}} (account {{account}}) to reconnect.',
  },
  {
    eventKey: 'service_suspended',
    channel: 'sms',
    body: 'Service suspended. Pay KES {{amount}} via Paybill {{paybill}} account {{account}} to reconnect.',
  },
  {
    eventKey: 'service_restored',
    channel: 'in_app',
    body: 'Hi {{name}}, your internet is back online. {{plan}} is active on account {{account}}.',
  },
  {
    eventKey: 'service_restored',
    channel: 'sms',
    body: 'Service restored for {{account}}. Enjoy your {{plan}}.',
  },
  {
    eventKey: 'outage',
    channel: 'in_app',
    body: 'We are aware of a network issue in your area. Our team is working on it. Account {{account}}.',
  },
  {
    eventKey: 'outage',
    channel: 'sms',
    body: 'Network outage update: we are fixing an issue in your area. Account {{account}}.',
  },
  {
    eventKey: 'ticket_update',
    channel: 'in_app',
    body: 'Hi {{name}}, there is an update on your support ticket. Open the app to read it.',
  },
  {
    eventKey: 'ticket_update',
    channel: 'sms',
    body: 'Support update for account {{account}}. Open the app for details.',
  },
];

/** Replace {{var}} placeholders; unknown keys left as-is. */
export function renderTemplate(body: string, vars: Partial<Record<MessageTemplateVar, string>>): string {
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, key: string) => {
    const k = key.toLowerCase() as MessageTemplateVar;
    return vars[k] ?? `{{${key}}}`;
  });
}

/** The values we really have: "0" is not an amount to ask for, and blanks are left out. */
export function knownVars(vars: Partial<Record<MessageTemplateVar, string>>): Partial<Record<MessageTemplateVar, string>> {
  const known = Object.fromEntries(Object.entries(vars).filter(([k, v]) => !!v?.trim() && !(k === 'amount' && Number(v.replace(/,/g, '')) === 0)));
  return { name: 'there', plan: 'your plan', ...known };
}

/**
 * Text for one customer. ISPs write their own templates, so a value we don't have takes its words
 * with it ("via Paybill …", "for KES …"), or else its sentence. Never prints an empty value or {{…}}.
 */
export function renderMessage(body: string, vars: Partial<Record<MessageTemplateVar, string>>): string {
  const known = knownVars(vars);
  const hasGap = (s: string) => [...s.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)].some((m) => !known[m[1].toLowerCase() as MessageTemplateVar]);
  let text = body.replace(/\s*\(([^()]*)\)/g, (m, inner: string) => (hasGap(inner) ? '' : m));
  if (!known.paybill) {
    text = text.replace(
      /\s*(?:\bor pay\s+)?(?:\b(?:via|using|through|to|on)\s+)?(?:M-?Pesa\s+)?Paybill\s*(?:no\.?|number)?\s*:?\s*\{\{\s*paybill\s*\}\}(?:,?\s*(?:(?:using|with|and)\s+)?account\s*(?:no\.?|number)?\s*:?\s*\{\{\s*account\s*\}\})?/gi,
      '',
    );
  }
  if (!known.amount) {
    text = text
      .replace(/(payment received):\s*KES\s*\{\{\s*amount\s*\}\}/gi, '$1')
      .replace(/\breceived KES\s*\{\{\s*amount\s*\}\}/gi, 'received your payment')
      .replace(/\s+(?:for|of)\s+KES\s*\{\{\s*amount\s*\}\}/gi, '')
      .replace(/\s*KES\s*\{\{\s*amount\s*\}\}/gi, '');
  }
  if (!known.due_date) text = text.replace(/\bexpires(?:\s+on)?\s+\{\{\s*due_date\s*\}\}/gi, 'expires soon');
  const sentences = text.split(/(?<=[.!?])(?=\s)|(?<=\n)/).filter((s) => !hasGap(s));
  return renderTemplate(sentences.join(''), known)
    .replace(/\byour your plan\b/gi, 'your plan')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function eventTitle(eventKey: MessageEventKey): string {
  switch (eventKey) {
    case 'payment_success':
      return 'Payment received';
    case 'payment_failed':
      return 'Payment not confirmed';
    case 'renewal_reminder_7d':
    case 'renewal_reminder_5d':
    case 'renewal_reminder_2d':
    case 'renewal_reminder_3d':
      return 'Internet expires soon';
    case 'renewal_reminder_1d':
      return 'Internet expires tomorrow';
    case 'expiry_today':
      return 'Internet expires today';
    case 'expiry_1d_ago':
    case 'expiry_3d_ago':
      return 'Your package has ended';
    case 'service_suspended':
      return 'Service suspended';
    case 'service_restored':
      return 'Service restored';
    case 'outage':
      return 'Network outage';
    case 'ticket_update':
      return 'Ticket update';
    case 'broadcast':
      return 'Broadcast';
  }
}

export function notificationTypeFor(eventKey: MessageEventKey): 'expiry' | 'payment' | 'outage' | 'promo' | 'system' {
  if (eventKey === 'broadcast') return 'promo';
  if (eventKey.startsWith('payment')) return 'payment';
  if (eventKey.includes('renewal') || eventKey.includes('expiry') || eventKey.includes('suspended') || eventKey.includes('restored')) {
    return 'expiry';
  }
  if (eventKey === 'outage') return 'outage';
  if (eventKey === 'ticket_update') return 'system';
  return 'system';
}

/** Strip HTML/script tags and control chars from plain landing / CTA fields. */
export function sanitizePlainText(input: string, max: number): string {
  return input
    .replace(/<[^>]*>/g, '')
    .replace(/[^\P{Cc}\t\n\r]/gu, '')
    .trim()
    .slice(0, max);
}
