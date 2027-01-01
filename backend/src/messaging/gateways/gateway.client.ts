import { Injectable } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { assertSafeUrl, guardedHttpAgent, guardedHttpsAgent, OutboundBlockedError } from '../../common/outbound';
import { judge, renderRequest, type HttpSmsSpec, type LookupSpec, type SendVars } from './gateway-spec';

export interface GatewayAttempt {
  ok: boolean;
  providerMessageId: string | null;
  /** Short, safe to store: never contains the request or credentials. */
  reason: string | null;
  httpStatus: number | null;
  latencyMs: number;
  /** The request may have reached the provider (no answer): failing over can duplicate. */
  ambiguous: boolean;
  /** First 300 characters of the response, for the test screen only (never logged). */
  snippet: string | null;
}

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
/** A proxy gave up waiting for the provider, which may still have sent it. */
const NO_ANSWER_STATUS = new Set([504, 520, 524]);
/** Nothing was sent: the connection was never made. */
const NOT_REACHED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_INVALID_URL', 'ERR_BAD_OPTION']);

/** For a failed request: whether the provider may have taken it all the same. */
export function maybeReached(err: unknown): boolean {
  const ax = err as AxiosError;
  if (ax?.response) return NO_ANSWER_STATUS.has(ax.response.status);
  return !!ax?.isAxiosError && !!ax.request && !NOT_REACHED.has(ax.code ?? '');
}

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
        ambiguous: !verdict.ok && NO_ANSWER_STATUS.has(res.status),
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
      const ambiguous = maybeReached(ax);
      if (ax.code === 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' || /maxContentLength/.test(ax.message)) return fail('Provider response too large', { ambiguous });
      return fail(`Could not reach the provider (${ax.code ?? 'network error'})`, { ambiguous });
    }
  }

  /** Asks a provider something (a result, what is left). Returns its parsed answer; throws a short, safe reason. */
  async ask(spec: LookupSpec, vars: SendVars): Promise<unknown> {
    const req = renderRequest(spec, vars);
    assertSafeUrl(req.url);
    const res = await axios
      .request<string>({
        method: req.method,
        url: req.url,
        headers: req.headers,
        data: req.body,
        timeout: TIMEOUT_MS,
        maxRedirects: 0,
        maxContentLength: MAX_RESPONSE_BYTES,
        responseType: 'text',
        transformResponse: (d: string) => d,
        validateStatus: () => true,
        httpsAgent: guardedHttpsAgent,
        httpAgent: guardedHttpAgent,
        proxy: false,
      })
      .catch((err: AxiosError) => {
        // The error carries the request, and so the key: only its code leaves here.
        throw new Error(`Could not reach the provider (${err.code ?? 'network error'})`);
      });
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    return parseBody(res.data);
  }
}
