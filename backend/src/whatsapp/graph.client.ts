import { createHmac, timingSafeEqual } from 'node:crypto';
import axios, { AxiosError, type AxiosInstance } from 'axios';
import { env } from '../config/env';

/** A Graph API call failed; `message` is safe to show to the ISP. */
export class GraphError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly status?: number,
  ) {
    super(message);
  }
}

function toGraphError(err: unknown): GraphError {
  if (err instanceof AxiosError) {
    const e = (err.response?.data as { error?: { message?: string; code?: number; error_user_msg?: string } } | undefined)?.error;
    return new GraphError(e?.error_user_msg || e?.message || err.message, e?.code, err.response?.status);
  }
  return new GraphError((err as Error).message ?? 'WhatsApp request failed');
}

/**
 * Meta Graph API calls for WhatsApp Cloud API (Tech Provider onboarding, §19.1).
 * The base URL and version come from config so tests run against a local fake.
 */
export class GraphClient {
  private readonly http: AxiosInstance;

  constructor() {
    this.http = axios.create({ baseURL: `${env.META_GRAPH_URL.replace(/\/$/, '')}/${env.META_GRAPH_VERSION}`, timeout: 15_000 });
  }

  private async call<T>(fn: () => Promise<{ data: T }>): Promise<T> {
    try {
      return (await fn()).data;
    } catch (err) {
      throw toGraphError(err);
    }
  }

  /** Embedded Signup: the 5-minute code from FB.login becomes the business token. */
  async exchangeCode(code: string): Promise<string> {
    const d = await this.call(() =>
      this.http.get<{ access_token?: string }>('/oauth/access_token', {
        params: { client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, code },
      }),
    );
    if (!d.access_token) throw new GraphError('Meta did not return an access token');
    return d.access_token;
  }

  /** Our app receives this WABA's message webhooks. */
  async subscribeApp(wabaId: string, token: string): Promise<void> {
    await this.call(() => this.http.post(`/${encodeURIComponent(wabaId)}/subscribed_apps`, null, { headers: { Authorization: `Bearer ${token}` } }));
  }

  /** Registers the number for Cloud API; `pin` becomes its two-step verification PIN. */
  async register(phoneNumberId: string, token: string, pin: string): Promise<void> {
    await this.call(() =>
      this.http.post(`/${encodeURIComponent(phoneNumberId)}/register`, { messaging_product: 'whatsapp', pin }, { headers: { Authorization: `Bearer ${token}` } }),
    );
  }

  async phoneNumber(phoneNumberId: string, token: string): Promise<{ displayPhone: string | null; verifiedName: string | null }> {
    const d = await this.call(() =>
      this.http.get<{ display_phone_number?: string; verified_name?: string }>(`/${encodeURIComponent(phoneNumberId)}`, {
        params: { fields: 'display_phone_number,verified_name' },
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    return { displayPhone: d.display_phone_number ?? null, verifiedName: d.verified_name ?? null };
  }

  /** Free-form text; only valid inside the 24-hour customer-service window. */
  async sendText(phoneNumberId: string, token: string, to: string, body: string): Promise<string | null> {
    const d = await this.call(() =>
      this.http.post<{ messages?: { id: string }[] }>(
        `/${encodeURIComponent(phoneNumberId)}/messages`,
        { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: body.slice(0, 4096) } },
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );
    return d.messages?.[0]?.id ?? null;
  }

  /** Message templates live on the WhatsApp Business Account (WABA). */
  async createTemplate(wabaId: string, token: string, t: Record<string, unknown>): Promise<{ id: string; status: string }> {
    return this.call(() => this.http.post<{ id: string; status: string }>(`/${encodeURIComponent(wabaId)}/message_templates`, t, { headers: { Authorization: `Bearer ${token}` } }));
  }

  async listTemplates(wabaId: string, token: string, name: string): Promise<{ name: string; language: string; status: string; id: string; rejected_reason?: string }[]> {
    const d = await this.call(() =>
      this.http.get<{ data?: { name: string; language: string; status: string; id: string; rejected_reason?: string }[] }>(`/${encodeURIComponent(wabaId)}/message_templates`, {
        params: { name, fields: 'name,language,status,id,rejected_reason', limit: 50 },
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    return d.data ?? [];
  }

  async sendTemplate(phoneNumberId: string, token: string, to: string, template: Record<string, unknown>): Promise<string | null> {
    const d = await this.call(() =>
      this.http.post<{ messages?: { id: string }[] }>(
        `/${encodeURIComponent(phoneNumberId)}/messages`,
        { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template', template },
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );
    return d.messages?.[0]?.id ?? null;
  }

  async sendInteractive(phoneNumberId: string, token: string, to: string, interactive: Record<string, unknown>): Promise<string | null> {
    const d = await this.call(() =>
      this.http.post<{ messages?: { id: string }[] }>(
        `/${encodeURIComponent(phoneNumberId)}/messages`,
        { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive', interactive },
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );
    return d.messages?.[0]?.id ?? null;
  }
}

/** X-Hub-Signature-256: HMAC-SHA256 of the exact request bytes with the app secret. */
export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string | undefined): boolean {
  if (!rawBody?.length || !header || !appSecret) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!m) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const given = Buffer.from(m[1], 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
