import { createHmac, timingSafeEqual } from 'node:crypto';
import axios, { AxiosError } from 'axios';
import { GraphError } from './graph.client';

/**
 * WhatsApp through a Business Solution Provider, for ISPs who already have an account there.
 * Meta's Cloud API directly (Embedded Signup) stays the default: it has no middleman fee.
 *
 * - 360dialog: a Cloud API proxy (same message and webhook format), flat monthly fee, no per-message markup.
 *   Docs: https://docs.360dialog.com/docs/messaging-api/api-reference/messages.md
 * - Twilio: its own Messages API, adds about US$0.005 per message each way on top of Meta's fees.
 *   Docs: https://www.twilio.com/docs/whatsapp/api
 */

const D360_BASE = 'https://waba-v2.360dialog.io';
const TIMEOUT_MS = 15_000;

function wrap(err: unknown, who: string): never {
  if (err instanceof AxiosError) {
    const d = err.response?.data as { error?: { message?: string; code?: number }; message?: string; meta?: { developer_message?: string } } | undefined;
    const msg = d?.error?.message ?? d?.message ?? d?.meta?.developer_message ?? err.message;
    const status = err.response?.status;
    // 401/403 behave like Meta's expired token (190): the ISP has to reconnect.
    throw new GraphError(`${who}: ${msg}`.slice(0, 300), status === 401 || status === 403 ? 190 : (d?.error?.code ?? status ?? 0));
  }
  throw new GraphError(`${who}: ${err instanceof Error ? err.message : 'request failed'}`, 0);
}

export const dialog360 = {
  /** Points the number's webhooks at us; also proves the API key works (201). */
  async setWebhook(apiKey: string, url: string): Promise<void> {
    try {
      await axios.post(`${D360_BASE}/v1/configs/webhook`, { url }, { headers: { 'D360-API-KEY': apiKey }, timeout: TIMEOUT_MS });
    } catch (err) {
      wrap(err, '360dialog');
    }
  },

  async sendText(apiKey: string, to: string, body: string): Promise<string | null> {
    try {
      const { data } = await axios.post<{ messages?: { id: string }[] }>(
        `${D360_BASE}/messages`,
        { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body, preview_url: false } },
        { headers: { 'D360-API-KEY': apiKey }, timeout: TIMEOUT_MS },
      );
      return data.messages?.[0]?.id ?? null;
    } catch (err) {
      wrap(err, '360dialog');
    }
  },

  async createTemplate(apiKey: string, t: Record<string, unknown>): Promise<{ id: string | null; status: string }> {
    try {
      const { data } = await axios.post<{ id?: string; status?: string }>(`${D360_BASE}/v1/configs/templates`, t, { headers: { 'D360-API-KEY': apiKey }, timeout: TIMEOUT_MS });
      return { id: data.id ?? null, status: data.status ?? 'PENDING' };
    } catch (err) {
      wrap(err, '360dialog');
    }
  },

  async listTemplates(apiKey: string): Promise<{ name: string; language: string; status: string; id?: string; rejected_reason?: string }[]> {
    try {
      const { data } = await axios.get<{ waba_templates?: { name: string; language: string; status: string; id?: string; rejected_reason?: string }[] }>(`${D360_BASE}/v1/configs/templates`, {
        headers: { 'D360-API-KEY': apiKey },
        params: { limit: 250 },
        timeout: TIMEOUT_MS,
      });
      return data.waba_templates ?? [];
    } catch (err) {
      wrap(err, '360dialog');
    }
  },

  async sendTemplate(apiKey: string, to: string, template: Record<string, unknown>): Promise<string | null> {
    try {
      const { data } = await axios.post<{ messages?: { id: string }[] }>(
        `${D360_BASE}/messages`,
        { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template', template },
        { headers: { 'D360-API-KEY': apiKey }, timeout: TIMEOUT_MS },
      );
      return data.messages?.[0]?.id ?? null;
    } catch (err) {
      wrap(err, '360dialog');
    }
  },

  async sendInteractive(apiKey: string, to: string, interactive: Record<string, unknown>): Promise<string | null> {
    try {
      const { data } = await axios.post<{ messages?: { id: string }[] }>(
        `${D360_BASE}/messages`,
        { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive', interactive },
        { headers: { 'D360-API-KEY': apiKey }, timeout: TIMEOUT_MS },
      );
      return data.messages?.[0]?.id ?? null;
    } catch (err) {
      wrap(err, '360dialog');
    }
  },
};

const twilioAuth = (sid: string, token: string) => ({ username: sid, password: token });

export const twilioWa = {
  /** Proves the account SID and auth token work. */
  async check(accountSid: string, authToken: string): Promise<{ friendlyName: string | null }> {
    try {
      const { data } = await axios.get<{ friendly_name?: string }>(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}.json`, {
        auth: twilioAuth(accountSid, authToken),
        timeout: TIMEOUT_MS,
      });
      return { friendlyName: data.friendly_name ?? null };
    } catch (err) {
      wrap(err, 'Twilio');
    }
  },

  /** A template approved in Twilio (Content API): ContentSid plus {"1": "..."} variables. */
  async sendContent(accountSid: string, authToken: string, from: string, to: string, contentSid: string, values: string[]): Promise<string | null> {
    const vars = Object.fromEntries(values.map((v, i) => [String(i + 1), v]));
    const form = new URLSearchParams({ From: `whatsapp:${from}`, To: `whatsapp:+${to.replace(/^\+/, '')}`, ContentSid: contentSid, ContentVariables: JSON.stringify(vars) });
    try {
      const { data } = await axios.post<{ sid?: string }>(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, form.toString(), {
        auth: twilioAuth(accountSid, authToken),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: TIMEOUT_MS,
      });
      return data.sid ?? null;
    } catch (err) {
      wrap(err, 'Twilio');
    }
  },

  async sendText(accountSid: string, authToken: string, from: string, to: string, body: string): Promise<string | null> {
    const form = new URLSearchParams({ From: `whatsapp:${from}`, To: `whatsapp:+${to.replace(/^\+/, '')}`, Body: body });
    try {
      const { data } = await axios.post<{ sid?: string }>(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, form.toString(), {
        auth: twilioAuth(accountSid, authToken),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: TIMEOUT_MS,
      });
      return data.sid ?? null;
    } catch (err) {
      wrap(err, 'Twilio');
    }
  },
};

/**
 * Twilio's request signature: base64 HMAC-SHA1 of the full URL followed by every POST field
 * (sorted by name, name then value), keyed with the auth token.
 * https://www.twilio.com/docs/usage/security#validating-requests
 */
export function verifyTwilioSignature(url: string, params: Record<string, unknown>, authToken: string, header: string | undefined): boolean {
  if (!header) return false;
  const data = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + (typeof params[k] === 'string' ? (params[k]) : ''), url);
  const expected = createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
  const [a, b] = [Buffer.from(expected), Buffer.from(header)];
  return a.length === b.length && timingSafeEqual(a, b);
}
