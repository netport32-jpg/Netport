import type { MessageEventKey, WhatsappTemplateLanguage } from '../database/schema';
import type { TemplateVars } from '../messaging/templates.service';

export type WaParam = 'name' | 'plan' | 'amount' | 'account' | 'paybill' | 'due_date';

export const WA_SAMPLE: Record<WaParam, string> = {
  name: 'Jane',
  plan: 'Home 10Mbps',
  amount: '2,500',
  account: 'ABC1001',
  paybill: '123456',
  due_date: '25 Nov',
};

/**
 * Ready-made WhatsApp notices. Meta approves UTILITY templates quickly when they are plain
 * account updates with no promotion, so these stay factual. {{n}} is the n-th entry of params.
 */
export const WA_PRESETS: { eventKey: MessageEventKey; label: string; params: WaParam[]; body: Record<WhatsappTemplateLanguage, string> }[] = [
  {
    eventKey: 'payment_success',
    label: 'Payment received',
    params: ['name', 'amount', 'plan', 'due_date'],
    body: {
      en: 'Hello {{1}}, we have received your payment of KES {{2}} for {{3}}. Your internet is active until {{4}}. Thank you.',
      sw: 'Habari {{1}}, tumepokea malipo yako ya KES {{2}} kwa {{3}}. Intaneti yako iko hai hadi {{4}}. Asante.',
    },
  },
  {
    eventKey: 'renewal_reminder_3d',
    label: 'Renewal in 3 days',
    params: ['name', 'plan', 'due_date', 'amount', 'paybill', 'account'],
    body: {
      en: 'Hello {{1}}, your {{2}} plan ends on {{3}}. To stay connected, pay KES {{4}} to Paybill {{5}}, account {{6}}.',
      sw: 'Habari {{1}}, kifurushi chako cha {{2}} kinaisha tarehe {{3}}. Ili kuendelea, lipa KES {{4}} kwa Paybill {{5}}, akaunti {{6}}.',
    },
  },
  {
    eventKey: 'renewal_reminder_1d',
    label: 'Renewal tomorrow',
    params: ['name', 'plan', 'amount', 'paybill', 'account'],
    body: {
      en: 'Hello {{1}}, your {{2}} plan ends tomorrow. Pay KES {{3}} to Paybill {{4}}, account {{5}}, to stay connected.',
      sw: 'Habari {{1}}, kifurushi chako cha {{2}} kinaisha kesho. Lipa KES {{3}} kwa Paybill {{4}}, akaunti {{5}}, ili kuendelea.',
    },
  },
  {
    eventKey: 'expiry_today',
    label: 'Plan ends today',
    params: ['name', 'plan', 'amount', 'paybill', 'account'],
    body: {
      en: 'Hello {{1}}, your {{2}} plan ends today. Pay KES {{3}} to Paybill {{4}}, account {{5}}, to stay connected.',
      sw: 'Habari {{1}}, kifurushi chako cha {{2}} kinaisha leo. Lipa KES {{3}} kwa Paybill {{4}}, akaunti {{5}}, ili kuendelea.',
    },
  },
  {
    eventKey: 'service_suspended',
    label: 'Service paused for payment',
    params: ['name', 'amount', 'paybill', 'account'],
    body: {
      en: 'Hello {{1}}, your internet has been paused because the plan ended. Pay KES {{2}} to Paybill {{3}}, account {{4}}, and it comes back on automatically.',
      sw: 'Habari {{1}}, intaneti yako imesimamishwa kwa sababu kifurushi kimeisha. Lipa KES {{2}} kwa Paybill {{3}}, akaunti {{4}}, na itarudi yenyewe.',
    },
  },
  {
    eventKey: 'service_restored',
    label: 'Service back on',
    params: ['name', 'plan', 'due_date'],
    body: {
      en: 'Hello {{1}}, your {{2}} internet is back on and active until {{3}}.',
      sw: 'Habari {{1}}, intaneti yako ya {{2}} imerudi na iko hai hadi {{3}}.',
    },
  },
  {
    eventKey: 'payment_failed',
    label: 'Payment failed',
    params: ['name', 'amount'],
    body: {
      en: 'Hello {{1}}, your payment of KES {{2}} did not go through. Please try again or reply here for help.',
      sw: 'Habari {{1}}, malipo yako ya KES {{2}} hayakufaulu. Tafadhali jaribu tena au jibu hapa kwa msaada.',
    },
  },
];

/** Meta's rule: lowercase letters, digits and underscores. */
export const waTemplateName = (eventKey: string) => `np_${eventKey}`.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 512);

/** Placeholders must be {{1}}…{{n}} in order, one per param, and no others. */
export function checkWaBody(body: string, params: string[]): string | null {
  const found = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  const want = params.map((_, i) => i + 1);
  if (found.length !== new Set(found).size) return 'Use each {{n}} once';
  if (found.sort((a, b) => a - b).join(',') !== want.join(',')) return `Use {{1}} to {{${params.length}}}, one for each value`;
  if (/^\s*\{\{|\}\}\s*$/.test(body)) return "Meta doesn't accept a template that starts or ends with a value";
  if (body.length > 1024) return 'At most 1,024 characters';
  return null;
}

export const waValues = (params: string[], vars: TemplateVars): string[] => params.map((p) => (vars as Record<string, string | undefined>)[p]?.trim() || '-');

export const renderWa = (body: string, values: string[]) => body.replace(/\{\{(\d+)\}\}/g, (_, n: string) => values[Number(n) - 1] ?? '');
