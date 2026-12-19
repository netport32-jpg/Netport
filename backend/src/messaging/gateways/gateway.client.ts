import { Injectable } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { assertSafeUrl, guardedHttpAgent, guardedHttpsAgent, OutboundBlockedError } from '../../common/outbound';
import { judge, renderRequest, type HttpSmsSpec, type SendVars } from './gateway-spec';

export interface GatewayAttempt {
  ok: boolean;
  providerMessageId: string | null;
  /** Short, safe to store: never contains the request or credentials. */
  reason: string | null;
  httpStatus: number | null;
  latencyMs: number;
  /** The request may have reached the provider (timeout): failing over can duplicate. */
  ambiguous: boolean;
  /** First 300 characters of the response, for the test screen only (never logged). */
  snippet: string | null;
}

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

function parseBody(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Some providers answer form-encoded or plain text.
    if (/^[\w.-]+=/.test(text) && !text.includes(' ')) return Object.fromEntries(new URLSearchParams(text));
    return text;
  }
}

/** Sends one SMS through a connector definition. Never throws: every outcome is an attempt record. */
@Injectable()
export class SmsGatewayClient {
  async send(spec: HttpSmsSpec, vars: SendVars): Promise<GatewayAttempt> {
    const started = Date.now();
    const fail = (reason: string, extra: Partial<GatewayAttempt> = {}): GatewayAttempt => ({
      ok: false,
      providerMessageId: null,
      reason,
      httpStatus: null,
      latencyMs: Date.now() - started,
      ambiguous: false,
      snippet: null,
      ...extra,
    });
    let req;
    try {
      req = renderRequest(spec, vars);
      assertSafeUrl(req.url);
    } catch (err) {
      return fail(err instanceof Error ? err.message.slice(0, 200) : 'Invalid connector');
    }
    try {
      const res = await axios.request<string>({
        method: req.method,
        url: req.url,
        headers: req.headers,
        data: req.body,
        timeout: TIMEOUT_MS,
        maxRedirects: 0,
        maxContentLength: MAX_RESPONSE_BYTES,
        maxBodyLength: MAX_RESPONSE_BYTES,
        responseType: 'text',
        transformResponse: (d: string) => d,
        validateStatus: () => true,
        httpsAgent: guardedHttpsAgent,
        httpAgent: guardedHttpAgent,
        proxy: false,
      });
      const data = parseBody(res.data);
      const verdict = judge(spec, res.status, data);
      return {
        ok: verdict.ok,
        providerMessageId: verdict.providerMessageId,
        reason: verdict.reason,
        httpStatus: res.status,
        latencyMs: Date.now() - started,
        ambiguous: false,
        snippet: typeof res.data === 'string' ? res.data.slice(0, 300) : null,
      };
    } catch (err) {
      if (err instanceof OutboundBlockedError || (err as AxiosError).cause instanceof OutboundBlockedError) {
        return fail(((err as AxiosError).cause)?.message ?? (err as Error).message);
      }
      const ax = err as AxiosError;
      if (ax.code === 'ECONNABORTED' || ax.code === 'ETIMEDOUT') return fail('Timed out waiting for the provider', { ambiguous: true });
      if (ax.code === 'ENOTFOUND' || ax.code === 'EAI_AGAIN') return fail('Provider hostname not found');
      if (ax.code === 'ECONNREFUSED') return fail('Provider refused the connection');
      if (ax.code === 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' || /maxContentLength/.test(ax.message)) return fail('Provider response too large');
      return fail(`Could not reach the provider (${ax.code ?? 'network error'})`);
    }
  }
}
