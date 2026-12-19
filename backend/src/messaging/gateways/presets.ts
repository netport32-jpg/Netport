import type { HttpSmsSpec } from './gateway-spec';

export interface PresetField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  help?: string;
  /** Validation for non-secret values (e.g. a hostname). */
  pattern?: string;
  patternHint?: string;
}

export interface SmsPreset {
  key: string;
  name: string;
  /** Where we checked the request shape. Every preset was compared against these docs on `checkedOn`. */
  docsUrl: string;
  checkedOn: string;
  fields: PresetField[];
  senderRequired: boolean;
  /** Where the ISP pastes our inbound / delivery-report URLs in the provider's dashboard. */
  webhookHelp?: string;
  spec: HttpSmsSpec;
}

/** Shared by Celcom Africa and Advanta (same platform). Their docs spell the code key both ways. */
const quickSmsPlatform = (url: string): HttpSmsSpec => ({
  method: 'POST',
  url,
  bodyFormat: 'json',
  body: { apikey: '{{secret.apiKey}}', partnerID: '{{config.partnerId}}', message: '{{message}}', shortcode: '{{sender}}', mobile: '{{to}}' },
  success: { paths: ['responses.0.response-code', 'responses.0.respose-code'], equals: ['200'] },
  messageIdPaths: ['responses.0.messageid'],
});

const quickSmsFields: PresetField[] = [
  { key: 'partnerId', label: 'Partner ID', secret: false, required: true, pattern: '^[0-9]{1,12}$', patternHint: 'Digits only' },
  { key: 'apiKey', label: 'API key', secret: true, required: true },
];

/**
 * Verified presets (§18). A provider is listed only after its request/response shape was checked
 * against its current API docs; every gateway must also pass a live test SMS before it is used.
 * Providers not listed here (e.g. Onfon, TextSMS, Mobitech) work through the generic HTTP connector.
 */
export const SMS_PRESETS: readonly SmsPreset[] = [
  {
    key: 'africastalking',
    name: "Africa's Talking",
    docsUrl: 'https://developers.africastalking.com/docs/sms/sending',
    checkedOn: '2026-12-17',
    fields: [
      { key: 'username', label: 'Username', secret: false, required: true, pattern: '^[A-Za-z0-9_.-]{1,80}$', patternHint: 'Your AT app username' },
      { key: 'apiKey', label: 'API key', secret: true, required: true },
    ],
    senderRequired: false,
    webhookHelp: 'In the AT dashboard: SMS → Callback URLs. Paste the inbound URL under "Incoming messages" and the delivery URL under "Delivery reports".',
    spec: {
      method: 'POST',
      url: 'https://api.africastalking.com/version1/messaging',
      headers: { apiKey: '{{secret.apiKey}}' },
      bodyFormat: 'form',
      body: { username: '{{config.username}}', to: '{{to_e164}}', message: '{{message}}', from: '{{sender}}' },
      success: { paths: ['SMSMessageData.Recipients.0.status'], equals: ['Success'] },
      messageIdPaths: ['SMSMessageData.Recipients.0.messageId'],
      inbound: { from: 'from', text: 'text' },
      dlr: { id: 'id', status: 'status', delivered: ['Success'], failed: ['Failed', 'Rejected'] },
    },
  },
  {
    key: 'celcom',
    name: 'Celcom Africa',
    docsUrl: 'https://celcomafrica.com/developers',
    checkedOn: '2026-12-17',
    fields: quickSmsFields,
    senderRequired: true,
    spec: quickSmsPlatform('https://isms.celcomafrica.com/api/services/sendsms/'),
  },
  {
    key: 'advanta',
    name: 'Advanta Africa',
    docsUrl: 'https://developers.advantasms.com/sms-api/send-sms.html',
    checkedOn: '2026-12-17',
    fields: quickSmsFields,
    senderRequired: true,
    spec: quickSmsPlatform('https://quicksms.advantasms.com/api/services/sendsms/'),
  },
  {
    // Same "sendsms" platform as Celcom and Advanta (apikey + partnerID, responses[0].respose-code).
    key: 'textsms',
    name: 'TextSMS',
    docsUrl: 'https://textsms.co.ke/bulk-sms-api/',
    checkedOn: '2026-12-17',
    fields: quickSmsFields,
    senderRequired: true,
    spec: quickSmsPlatform('https://sms.textsms.co.ke/api/services/sendsms/'),
  },
  {
    key: 'twilio',
    name: 'Twilio',
    docsUrl: 'https://www.twilio.com/docs/messaging/api/message-resource',
    checkedOn: '2026-12-17',
    fields: [
      { key: 'accountSid', label: 'Account SID', secret: false, required: true, pattern: '^AC[0-9a-fA-F]{32}$', patternHint: 'Starts with AC' },
      { key: 'authToken', label: 'Auth token', secret: true, required: true },
    ],
    senderRequired: true,
    webhookHelp: 'On your Twilio number: Messaging → "A message comes in" → paste the inbound URL (HTTP POST).',
    spec: {
      method: 'POST',
      url: 'https://api.twilio.com/2010-04-01/Accounts/{{config.accountSid}}/Messages.json',
      auth: { type: 'basic', username: '{{config.accountSid}}', password: '{{secret.authToken}}' },
      bodyFormat: 'form',
      body: { To: '{{to_e164}}', From: '{{sender}}', Body: '{{message}}' },
      success: { paths: ['status'], equals: ['queued', 'accepted', 'scheduled', 'sending', 'sent'] },
      messageIdPaths: ['sid'],
      inbound: { from: 'From', text: 'Body' },
    },
  },
  {
    key: 'infobip',
    name: 'Infobip',
    docsUrl: 'https://www.infobip.com/docs/tutorials/send-your-first-sms-message-using-infobip-api',
    checkedOn: '2026-12-17',
    fields: [
      {
        key: 'baseUrl',
        label: 'Base URL host',
        secret: false,
        required: true,
        pattern: '^[a-z0-9-]+\\.api\\.infobip\\.com$',
        patternHint: 'Like abc123.api.infobip.com (from your Infobip account)',
      },
      { key: 'apiKey', label: 'API key', secret: true, required: true, help: 'Needs the sms:message:send scope.' },
    ],
    senderRequired: true,
    spec: {
      method: 'POST',
      url: 'https://{{config.baseUrl}}/sms/3/messages',
      headers: { Authorization: 'App {{secret.apiKey}}' },
      bodyFormat: 'json',
      body: { messages: [{ sender: '{{sender}}', destinations: [{ to: '{{to}}' }], content: { text: '{{message}}' } }] },
      success: { paths: ['messages.0.status.groupName'], equals: ['PENDING', 'DELIVERED'] },
      messageIdPaths: ['messages.0.messageId'],
    },
  },
  {
    key: 'vonage',
    name: 'Vonage',
    docsUrl: 'https://developer.vonage.com/en/api/sms',
    checkedOn: '2026-12-17',
    fields: [
      { key: 'apiKey', label: 'API key', secret: false, required: true, pattern: '^[A-Za-z0-9]{6,16}$' },
      { key: 'apiSecret', label: 'API secret', secret: true, required: true },
    ],
    senderRequired: true,
    webhookHelp: 'In the Vonage dashboard: Settings → SMS settings → paste the inbound URL as "Inbound SMS webhooks" and the delivery URL as "Delivery receipts".',
    spec: {
      method: 'POST',
      url: 'https://rest.nexmo.com/sms/json',
      auth: { type: 'basic', username: '{{config.apiKey}}', password: '{{secret.apiSecret}}' },
      bodyFormat: 'form',
      body: { from: '{{sender}}', to: '{{to}}', text: '{{message}}', 'client-ref': '{{ref}}' },
      success: { paths: ['messages.0.status'], equals: ['0'] },
      messageIdPaths: ['messages.0.message-id'],
      inbound: { from: 'msisdn', text: 'text' },
      dlr: { id: 'messageId', status: 'status', delivered: ['delivered'], failed: ['failed', 'rejected', 'expired'] },
    },
  },
];

export const presetByKey = (key: string): SmsPreset | undefined => SMS_PRESETS.find((p) => p.key === key);

/** The request shape a gateway sends with: the preset's, or the ISP's own for the generic connector. */
export function specFor(gw: { provider: string; spec: HttpSmsSpec | null }): HttpSmsSpec {
  if (gw.provider === 'http') {
    if (!gw.spec) throw new Error('Generic gateway without a definition');
    return gw.spec;
  }
  const preset = presetByKey(gw.provider);
  if (!preset) throw new Error(`Unknown SMS preset ${gw.provider}`);
  return preset.spec;
}
