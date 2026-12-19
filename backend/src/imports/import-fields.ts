/**
 * Mapping importer building blocks (MASTER_PLAN §25.1): the fields an ISP's spreadsheet can map
 * to, the mapping itself, and the value transforms (Kenyan phones, dd/mm/yyyy dates, "KES 1,500"
 * money, tags, custom fields). Pure: no database, unit-tested on their own.
 */
import { z } from 'zod';
import { normalizeKePhone } from '../common/zod.pipe';
import type { CustomFieldType } from '../database/schema';

export type ImportTarget = 'customers' | 'payments';

export interface ImportField {
  key: string;
  label: string;
  required?: boolean;
  hint?: string;
  /** Header names that map here automatically (lower case, compared without punctuation). */
  synonyms: string[];
}

export const CUSTOMER_FIELDS: ImportField[] = [
  { key: 'fullName', label: 'Name', required: true, synonyms: ['name', 'full name', 'customer', 'customer name', 'client', 'client name', 'names', 'subscriber', 'fullname'] },
  { key: 'phone', label: 'Phone', required: true, synonyms: ['phone', 'mobile', 'phone number', 'mobile number', 'msisdn', 'tel', 'telephone', 'contact', 'phone no', 'mobile no', 'cell', 'cell phone'] },
  { key: 'email', label: 'Email', synonyms: ['email', 'e mail', 'email address', 'mail'] },
  { key: 'accountNumber', label: 'Account number', hint: 'Kept if given (letters and digits, up to 10); otherwise a new one is assigned.', synonyms: ['account', 'account number', 'account no', 'acc no', 'acc', 'account id', 'a c no', 'bill ref'] },
  { key: 'externalRef', label: 'ID in the old system', hint: 'Lets staff find them by their old number, and makes re-importing the same file safe.', synonyms: ['id', 'customer id', 'client id', 'old id', 'ref', 'reference', 'customer no', 'customer number', 'user id'] },
  { key: 'address', label: 'Address', synonyms: ['address', 'location', 'physical address', 'house', 'house no'] },
  { key: 'area', label: 'Area', synonyms: ['area', 'estate', 'zone', 'region', 'town', 'neighbourhood', 'neighborhood'] },
  { key: 'notes', label: 'Notes', synonyms: ['notes', 'note', 'comment', 'comments', 'remarks'] },
  { key: 'tags', label: 'Tags', hint: 'Separate several with commas or semicolons.', synonyms: ['tags', 'tag', 'labels', 'group', 'category', 'segment'] },
  { key: 'plan', label: 'Package', hint: 'Matched to your packages by name; map any that differ.', synonyms: ['package', 'plan', 'profile', 'product', 'plan name', 'service plan', 'bandwidth', 'speed package'] },
  { key: 'expiresAt', label: 'Paid until', hint: 'Service stays on until this date.', synonyms: ['expiry', 'expires', 'expiry date', 'expires at', 'expiration', 'paid until', 'valid until', 'due date', 'next due'] },
  { key: 'balance', label: 'Opening balance', hint: 'Credit they hold, or what they owe (choose which below).', synonyms: ['balance', 'credit', 'wallet', 'arrears', 'amount due', 'outstanding'] },
  { key: 'username', label: 'PPPoE / hotspot username', synonyms: ['username', 'user name', 'user', 'login', 'pppoe username', 'pppoe user', 'ppp username', 'secret name'] },
  { key: 'password', label: 'Service password', synonyms: ['password', 'pass', 'pppoe password', 'ppp password', 'secret'] },
  { key: 'serviceType', label: 'Service type', hint: 'pppoe or hotspot; otherwise from the package.', synonyms: ['service type', 'type', 'connection type', 'service'] },
  { key: 'framedIp', label: 'Static IP', synonyms: ['ip', 'static ip', 'ip address', 'framed ip', 'remote address'] },
  { key: 'router', label: 'Router', hint: 'Router name as in Routers; otherwise the default router below.', synonyms: ['router', 'nas', 'mikrotik', 'tower', 'site', 'pop'] },
];

export const PAYMENT_FIELDS: ImportField[] = [
  { key: 'customer', label: 'Customer', required: true, hint: 'Their account number, phone or old-system ID.', synonyms: ['customer', 'account', 'account number', 'acc no', 'phone', 'customer id', 'client id', 'client', 'mobile'] },
  { key: 'amount', label: 'Amount', required: true, synonyms: ['amount', 'paid', 'amount paid', 'kes', 'ksh', 'value', 'total'] },
  { key: 'paidAt', label: 'Date paid', required: true, synonyms: ['date', 'paid at', 'payment date', 'paid on', 'transaction date', 'time', 'completion time'] },
  { key: 'method', label: 'Method', synonyms: ['method', 'channel', 'payment method', 'mode', 'type'] },
  { key: 'reference', label: 'Reference', synonyms: ['reference', 'receipt', 'receipt no', 'mpesa code', 'transaction id', 'code', 'ref'] },
  { key: 'externalRef', label: 'Payment ID in the old system', synonyms: ['id', 'payment id', 'transaction no'] },
  { key: 'note', label: 'Note', synonyms: ['note', 'notes', 'description', 'details', 'narration'] },
];

export const fieldsFor = (target: ImportTarget) => (target === 'customers' ? CUSTOMER_FIELDS : PAYMENT_FIELDS);
export const CUSTOM_PREFIX = 'custom.';

export const MAX_IMPORT_ROWS = 10_000;
export const MAX_IMPORT_COLUMNS = 80;

export const mappingSchema = z
  .object({
    /** Field key (or `custom.<key>`) → the spreadsheet header it comes from. */
    columns: z.record(z.string().max(60), z.string().max(120)).default({}),
    dateFormat: z.enum(['dmy', 'mdy', 'ymd']).default('dmy'),
    /** A positive balance in their file is money the customer holds ("credit") or owes ("owed"). */
    balanceMeaning: z.enum(['credit', 'owed']).default('credit'),
    defaultServiceType: z.enum(['pppoe', 'hotspot']).default('pppoe'),
    defaultNasId: z.uuid().optional(),
    /** Package names in the file → package ids, for names that differ from ours. */
    planMap: z.record(z.string().max(120), z.uuid()).default({}),
    sourceSystem: z.string().trim().min(1).max(40).optional(),
  })
  .strict();
export type ImportMapping = z.infer<typeof mappingSchema>;

export const importPayloadSchema = z
  .object({
    target: z.enum(['customers', 'payments']),
    fileName: z.string().trim().max(200).optional(),
    headers: z.array(z.string().max(120)).min(1).max(MAX_IMPORT_COLUMNS),
    rows: z.array(z.array(z.string().max(2000)).max(MAX_IMPORT_COLUMNS)).min(1).max(MAX_IMPORT_ROWS),
    mapping: mappingSchema,
    /** Spreadsheet line of rows[0], so reported row numbers match their file (header on line 1 → 2). */
    firstLine: z.number().int().min(2).max(10_000).default(2),
  })
  .strict();
export type ImportPayload = z.infer<typeof importPayloadSchema>;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** First-pass mapping from header names (the UI lets the ISP correct it). */
export function guessColumns(target: ImportTarget, headers: string[], custom: { key: string; label: string }[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  const used = new Set<string>();
  const candidates: { key: string; names: string[] }[] = [
    ...fieldsFor(target).map((f) => ({ key: f.key, names: [squash(f.label), ...f.synonyms.map(squash)] })),
    ...(target === 'customers' ? custom.map((c) => ({ key: `${CUSTOM_PREFIX}${c.key}`, names: [squash(c.label), squash(c.key)] })) : []),
  ];
  for (const c of candidates) {
    const h = headers.find((x) => !used.has(x) && c.names.includes(squash(x)));
    if (h) {
      out[c.key] = h;
      used.add(h);
    }
  }
  return out;
}

// ---------------------------------------------------------------- transforms

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const bad = (message: string): Parsed<never> => ({ ok: false, message });

/** Excel turns 0712… into 712345678 or 254712345678.0; all of those are the same phone. */
export function parsePhone(raw: string): Parsed<string> {
  const n = normalizeKePhone(raw.trim().replace(/\.0+$/, ''));
  return n ? ok(n) : bad(`"${raw.slice(0, 30)}" is not a Kenyan mobile number`);
}

/** "KES 1,500.00", "Ksh 200", "1 500", "(250)" and "-250" → whole shillings. */
export function parseMoney(raw: string): Parsed<number> {
  let s = raw.trim();
  if (!s) return bad('Empty amount');
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/^(kes|ksh|kshs|sh)\.?\s*/i, '').replace(/[\s,]/g, '');
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return bad(`"${raw.slice(0, 30)}" is not an amount`);
  const n = Math.round(Number(s));
  if (n > 100_000_000) return bad('Amount is too large');
  return ok(negative ? -n : n);
}

export type DateFormat = ImportMapping['dateFormat'];

/** Offset of `tz` from UTC (minutes) at a given instant. */
function offsetMinutes(at: Date, tz: string): number {
  const name = new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
}

/** A wall-clock time in the ISP's timezone as an instant. */
export function zoned(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  return new Date(guess - offsetMinutes(new Date(guess), tz) * 60_000);
}

/**
 * Dates as ISPs' spreadsheets have them: "31/12/2026", "12/31/2026" (mdy), "2026-12-31",
 * "31-12-26", with or without "14:05", ISO timestamps, or Excel serial numbers (45657).
 * `endOfDay` gives 23:59:59 for a date without a time (an expiry covers the whole day).
 */
export function parseDate(raw: string, fmt: DateFormat, tz: string, opts: { endOfDay?: boolean } = {}): Parsed<Date> {
  const s = raw.trim();
  if (!s) return bad('Empty date');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? bad(`"${s}" is not a date`) : ok(d);
  }
  let y: number, mo: number, d: number;
  let h = opts.endOfDay ? 23 : 0;
  let mi = opts.endOfDay ? 59 : 0;
  let sec = opts.endOfDay ? 59 : 0;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    // Excel serial: days since 1899-12-30 (the 1900 leap-year bug included).
    const serial = Number(s);
    if (serial < 20_000 || serial > 80_000) return bad(`"${s}" is not a date`);
    const ms = Math.round((serial - 25_569) * 86_400_000);
    const t = new Date(ms);
    [y, mo, d] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
    if (serial % 1) [h, mi, sec] = [t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()];
  } else {
    const m = /^(\d{1,4})[/.\-\s](\d{1,2})[/.\-\s](\d{1,4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i.exec(s);
    if (!m) return bad(`"${s.slice(0, 30)}" is not a date`);
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (m[1].length === 4) [y, mo, d] = [a, b, c];
    else if (fmt === 'mdy') [mo, d, y] = [a, b, c];
    else if (fmt === 'ymd') [y, mo, d] = [a, b, c];
    else [d, mo, y] = [a, b, c];
    if (y < 100) y += 2000;
    if (m[4]) {
      h = Number(m[4]) % 24;
      if (m[7]) h = (Number(m[4]) % 12) + (m[7].toLowerCase() === 'pm' ? 12 : 0);
      mi = Number(m[5]);
      sec = Number(m[6] ?? 0);
    }
  }
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (mo < 1 || mo > 12 || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || y < 1990 || y > 2100 || mi > 59 || sec > 59) {
    return bad(`"${s.slice(0, 30)}" is not a valid date${fmt === 'dmy' ? ' (day/month/year)' : fmt === 'mdy' ? ' (month/day/year)' : ''}`);
  }
  return ok(zoned(y, mo, d, h, mi, sec, tz));
}

/** Same rules as tags typed in the app: lower case, letters/digits/space/-/_, up to 40 chars. */
export function parseTags(raw: string): string[] {
  const clean = (t: string) =>
    t
      .toLowerCase()
      .replace(/[^a-z0-9 _-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '')
      .trim()
      .slice(0, 40);
  return [...new Set(raw.split(/[;,|]/).map(clean).filter(Boolean))].slice(0, 20);
}

const TRUE = new Set(['yes', 'y', 'true', '1', 'ndio', 'on', 'x']);
const FALSE = new Set(['no', 'n', 'false', '0', 'hapana', 'off']);

export function parseBoolean(raw: string): Parsed<boolean> {
  const s = raw.trim().toLowerCase();
  if (TRUE.has(s)) return ok(true);
  if (FALSE.has(s)) return ok(false);
  return bad(`"${raw.slice(0, 20)}" is not yes/no`);
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
export const parseIp = (raw: string): Parsed<string> => (IPV4.test(raw.trim()) ? ok(raw.trim()) : bad(`"${raw.slice(0, 40)}" is not an IPv4 address`));

/** PPPoE / hotspot usernames: what RouterOS accepts and RADIUS can carry safely. */
export const parseUsername = (raw: string): Parsed<string> => {
  const s = raw.trim();
  return /^[A-Za-z0-9._@+-]{1,64}$/.test(s) ? ok(s) : bad(`"${s.slice(0, 40)}" can't be a username (letters, digits, . _ @ + - only)`);
};

export function parseServiceType(raw: string): Parsed<'pppoe' | 'hotspot'> {
  const s = squash(raw);
  if (['pppoe', 'ppp', 'pppoe client', 'home', 'fibre', 'fiber', 'broadband'].includes(s)) return ok('pppoe');
  if (['hotspot', 'hs', 'wifi', 'wi fi', 'voucher'].includes(s)) return ok('hotspot');
  return bad(`"${raw.slice(0, 20)}" is not pppoe or hotspot`);
}

export const planKey = (name: string) => squash(name);

// ---------------------------------------------------------------- custom fields

export interface CustomFieldDef {
  key: string;
  label: string;
  type: CustomFieldType;
  options: string[];
  required: boolean;
}

export type CustomValue = string | number | boolean;

/**
 * One custom field value, from a spreadsheet cell (string) or an API body (typed). Dates are
 * kept as YYYY-MM-DD; select values must be one of the options (case-insensitive match).
 */
export function coerceCustom(def: CustomFieldDef, raw: unknown, fmt: DateFormat = 'dmy', tz = 'Africa/Nairobi'): Parsed<CustomValue | null> {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return def.required ? bad(`${def.label} is required`) : ok(null);
  }
  if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') return bad(`${def.label}: not a valid value`);
  switch (def.type) {
    case 'text': {
      const s = String(raw).trim();
      return s.length > 500 ? bad(`${def.label}: at most 500 characters`) : ok(s);
    }
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(/,/g, ''));
      return Number.isFinite(n) ? ok(n) : bad(`${def.label}: "${String(raw).slice(0, 20)}" is not a number`);
    }
    case 'boolean':
      return typeof raw === 'boolean' ? ok(raw) : parseBoolean(String(raw));
    case 'select': {
      const s = String(raw).trim();
      const hit = def.options.find((o) => o.toLowerCase() === s.toLowerCase());
      return hit ? ok(hit) : bad(`${def.label}: "${s.slice(0, 30)}" is not one of ${def.options.slice(0, 5).join(', ')}`);
    }
    case 'date': {
      const s = String(raw).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return parseDate(s, 'ymd', 'UTC').ok ? ok(s) : bad(`${def.label}: "${s}" is not a date`);
      const d = parseDate(s, fmt, tz);
      if (!d.ok) return bad(`${def.label}: ${d.message}`);
      return ok(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d.value));
    }
  }
}
