import { z } from 'zod';

/**
 * How to send one SMS over HTTP (§18). Presets and the generic connector share this shape:
 * a preset is just a spec written by us, the generic connector one written by the ISP.
 *
 * Placeholders: {{to}} 2547…, {{to_e164}} +2547…, {{to_local}} 07…, {{message}}, {{sender}},
 * {{ref}} (our message key, for providers that take a client reference), {{config.x}}, {{secret.x}}.
 * Success is never a regex (user-supplied patterns can hang the worker): HTTP 2xx plus,
 * optionally, a value at a JSON path that must equal one of a list.
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

export interface HttpSmsSpec {
  method: 'POST' | 'GET';
  url: string;
  headers?: Record<string, string>;
  auth?: { type: 'none' } | { type: 'basic'; username: string; password: string } | { type: 'bearer'; token: string };
  /** json: body is JSON; form: body is a flat object sent urlencoded; none: no body (GET). */
  bodyFormat: 'json' | 'form' | 'none';
  /** Query string parameters (flat). Empty values are dropped. */
  query?: Record<string, string>;
  body?: JsonValue;
  success?: { paths: string[]; equals: string[] };
  /** Where the provider's message id is (first path that has a value). */
  messageIdPaths?: string[];
  /** Inbound SMS webhook: where to find the sender and the text (JSON body or form fields). */
  inbound?: { from: string; text: string };
  /** Delivery report webhook. */
  dlr?: { id: string; status: string; delivered: string[]; failed: string[] };
}

/** One request to a provider about a message or the account. {{ref}} is the provider's message id. */
export type LookupSpec = Pick<HttpSmsSpec, 'method' | 'url' | 'headers' | 'auth' | 'bodyFormat' | 'query' | 'body'>;

/** What a provider can be asked afterwards. Written by us for a preset, only from its own documentation. */
export interface SmsLookups {
  /** Did it arrive? Words not listed are kept as they are and count as "sent". */
  status?: { request: LookupSpec; path: string; delivered: string[]; failed: string[] };
  /** How many SMS are left. */
  balance?: { request: LookupSpec; path: string };
}

export interface SendVars {
  to: string;
  message: string;
  sender: string | null;
  ref: string;
  config: Record<string, string>;
  secrets: Record<string, string>;
}

const TOKEN = /\{\{\s*([a-z][a-z0-9_]*(?:\.[A-Za-z0-9_]+)?)\s*\}\}/g;
const BASE_TOKENS = new Set(['to', 'to_e164', 'to_local', 'message', 'sender', 'ref']);
const MAX_SPEC_BYTES = 8_000;

const zPathList = z.array(z.string().trim().min(1).max(120)).min(1).max(4);
const zFlat = z.record(z.string().trim().min(1).max(60), z.string().max(500));
const zJson: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([z.string().max(1000), z.number(), z.boolean(), z.null(), z.array(zJson).max(20), z.record(z.string().max(60), zJson)]),
);

const HEADER_NAME = /^[A-Za-z0-9-]{1,60}$/;
/** Never let a connector set these: they are ours or would smuggle a second request. */
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'proxy-authorization', 'te', 'upgrade']);

export const httpSmsSpecSchema = z
  .object({
    method: z.enum(['POST', 'GET']),
    url: z.string().trim().min(10).max(500),
    headers: z
      .record(z.string(), z.string().max(500))
      .optional()
      .refine((h) => !h || Object.keys(h).length <= 10, 'At most 10 headers')
      .refine((h) => !h || Object.keys(h).every((k) => HEADER_NAME.test(k) && !FORBIDDEN_HEADERS.has(k.toLowerCase())), 'Invalid or reserved header name')
      .refine((h) => !h || Object.values(h).every((v) => !/[\r\n]/.test(v)), 'Header values cannot contain line breaks'),
    auth: z
      .discriminatedUnion('type', [
        z.object({ type: z.literal('none') }),
        z.object({ type: z.literal('basic'), username: z.string().max(200), password: z.string().max(200) }),
        z.object({ type: z.literal('bearer'), token: z.string().max(500) }),
      ])
      .optional(),
    bodyFormat: z.enum(['json', 'form', 'none']),
    query: zFlat.optional(),
    body: zJson.optional(),
    success: z.object({ paths: zPathList, equals: z.array(z.string().max(60)).min(1).max(10) }).optional(),
    messageIdPaths: zPathList.optional(),
    inbound: z.object({ from: z.string().trim().min(1).max(120), text: z.string().trim().min(1).max(120) }).optional(),
    dlr: z
      .object({
        id: z.string().trim().min(1).max(120),
        status: z.string().trim().min(1).max(120),
        delivered: z.array(z.string().max(40)).min(1).max(10),
        failed: z.array(z.string().max(40)).max(10),
      })
      .optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    if (JSON.stringify(s).length > MAX_SPEC_BYTES) ctx.addIssue({ code: 'custom', message: 'Connector definition is too large' });
    if (s.method === 'GET' && s.bodyFormat !== 'none') ctx.addIssue({ code: 'custom', path: ['bodyFormat'], message: 'GET requests have no body: put the fields in the query' });
    if (s.bodyFormat === 'form' && s.body !== undefined && !isFlatStrings(s.body)) ctx.addIssue({ code: 'custom', path: ['body'], message: 'Form bodies are flat name/value pairs' });
    if (s.bodyFormat === 'none' && s.body !== undefined) ctx.addIssue({ code: 'custom', path: ['body'], message: 'Remove the body or choose JSON/form' });
    const text = JSON.stringify([s.url, s.headers, s.auth, s.query, s.body]);
    if (!/\{\{\s*message\s*\}\}/.test(text)) ctx.addIssue({ code: 'custom', message: 'Use {{message}} somewhere in the request' });
    if (!/\{\{\s*to(_e164|_local)?\s*\}\}/.test(text)) ctx.addIssue({ code: 'custom', message: 'Use {{to}}, {{to_e164}} or {{to_local}} somewhere in the request' });
  });

function isFlatStrings(v: JsonValue): v is Record<string, string> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');
}

/** Every {{token}} used in a spec. */
export function tokensOf(spec: HttpSmsSpec): string[] {
  const text = JSON.stringify([spec.url, spec.headers, spec.auth, spec.query, spec.body]);
  return [...new Set([...text.matchAll(TOKEN)].map((m) => m[1]))];
}

/** Unknown tokens and config/secret names the connector needs but wasn't given. */
export function missingValues(spec: HttpSmsSpec, config: Record<string, string>, secretKeys: readonly string[]): string[] {
  const missing: string[] = [];
  for (const t of tokensOf(spec)) {
    if (BASE_TOKENS.has(t)) continue;
    const [ns, key] = t.split('.');
    if (ns === 'config' && key && config[key] !== undefined) continue;
    if (ns === 'secret' && key && secretKeys.includes(key)) continue;
    missing.push(t);
  }
  return missing;
}

/** 2547XXXXXXXX → the forms providers ask for. */
export function phoneForms(to: string) {
  const digits = to.replace(/\D/g, '');
  return { to: digits, to_e164: `+${digits}`, to_local: digits.startsWith('254') ? `0${digits.slice(3)}` : digits };
}

function lookup(token: string, v: SendVars): string {
  const forms = phoneForms(v.to);
  switch (token) {
    case 'to':
    case 'to_e164':
    case 'to_local':
      return forms[token];
    case 'message':
      return v.message;
    case 'sender':
      return v.sender ?? '';
    case 'ref':
      return v.ref;
  }
  const [ns, key] = token.split('.');
  const value = ns === 'config' ? v.config[key] : ns === 'secret' ? v.secrets[key] : undefined;
  if (value === undefined) throw new Error(`Connector uses {{${token}}} but it has no value`);
  return value;
}

export function renderString(template: string, v: SendVars): string {
  return template.replace(TOKEN, (_, t: string) => lookup(t, v));
}

function renderJson(value: JsonValue, v: SendVars): JsonValue {
  if (typeof value === 'string') return renderString(value, v);
  if (Array.isArray(value)) return value.map((x) => renderJson(x, v));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, renderJson(x, v)]));
  return value;
}

/** Flat values that render empty are left out (optional fields such as a sender ID). */
function renderFlat(values: Record<string, string> | undefined, v: SendVars): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, t] of Object.entries(values ?? {})) {
    const r = renderString(t, v);
    if (r !== '') out[k] = r;
  }
  return out;
}

export interface RenderedRequest {
  method: 'POST' | 'GET';
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

export function renderRequest(spec: LookupSpec, v: SendVars): RenderedRequest {
  const url = new URL(renderString(spec.url, v));
  for (const [k, val] of Object.entries(renderFlat(spec.query, v))) url.searchParams.set(k, val);
  const headers: Record<string, string> = { Accept: 'application/json' };
  for (const [k, t] of Object.entries(spec.headers ?? {})) {
    const r = renderString(t, v);
    if (/[\r\n]/.test(r)) throw new Error(`Header ${k} would contain a line break`);
    if (r !== '') headers[k] = r;
  }
  if (spec.auth?.type === 'basic') {
    headers.Authorization = `Basic ${Buffer.from(`${renderString(spec.auth.username, v)}:${renderString(spec.auth.password, v)}`).toString('base64')}`;
  } else if (spec.auth?.type === 'bearer') {
    headers.Authorization = `Bearer ${renderString(spec.auth.token, v)}`;
  }
  let body: string | undefined;
  if (spec.bodyFormat === 'json') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(renderJson(spec.body ?? {}, v));
  } else if (spec.bodyFormat === 'form') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(renderFlat((spec.body ?? {}) as Record<string, string>, v)).toString();
  }
  return { method: spec.method, url: url.toString(), headers, body };
}

/** `a.b.0.c` into parsed JSON (or a flat form object). Keys may contain dashes ("respose-code"). */
export function readPath(data: unknown, path: string): unknown {
  let cur: unknown = data;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const i = Number(part);
      cur = Number.isInteger(i) ? cur[i] : undefined;
    } else if (typeof cur === 'object') {
      cur = Object.prototype.hasOwnProperty.call(cur, part) ? (cur as Record<string, unknown>)[part] : undefined;
    } else {
      return undefined;
    }
  }
  return cur;
}

export function firstValue(data: unknown, paths: readonly string[] | undefined): string | null {
  for (const p of paths ?? []) {
    const v = readPath(data, p);
    if (v !== undefined && v !== null && v !== '' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) return String(v);
  }
  return null;
}

export interface SendVerdict {
  ok: boolean;
  providerMessageId: string | null;
  /** Why it failed, short and safe to log (never the whole response). */
  reason: string | null;
}

/** Decide from the HTTP status and parsed body whether the provider accepted the message. */
export function judge(spec: HttpSmsSpec, status: number, data: unknown): SendVerdict {
  const providerMessageId = firstValue(data, spec.messageIdPaths);
  if (status < 200 || status >= 300) return { ok: false, providerMessageId: null, reason: `HTTP ${status}` };
  if (spec.success) {
    const got = firstValue(data, spec.success.paths);
    if (got === null || !spec.success.equals.some((e) => e.toLowerCase() === got.toLowerCase())) {
      return { ok: false, providerMessageId, reason: `Provider said ${got === null ? 'nothing we recognise' : `"${got.slice(0, 60)}"`}` };
    }
  }
  return { ok: true, providerMessageId, reason: null };
}

export type DlrOutcome = 'delivered' | 'failed' | 'pending';

export function outcomeOf(words: { delivered: string[]; failed: string[] } | undefined, status: string): DlrOutcome {
  const s = status.trim().toLowerCase();
  if (words?.delivered.some((d) => d.toLowerCase() === s)) return 'delivered';
  if (words?.failed.some((d) => d.toLowerCase() === s)) return 'failed';
  return 'pending';
}

export const dlrOutcome = (spec: HttpSmsSpec, status: string): DlrOutcome => outcomeOf(spec.dlr, status);
