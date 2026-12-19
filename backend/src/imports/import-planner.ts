/**
 * Turns a mapped spreadsheet into planned records + row-level errors (MASTER_PLAN §25.1).
 * The dry run and the real run share this, so what the dry run promises is what happens.
 * Database checks are batched (one query per kind of conflict), not one per row.
 */
import { createHash } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { customers, nasDevices, plans, serviceAccounts } from '../database/schema';
import { unprocessable } from '../common/errors';
import { applyCustomValues } from './custom-fields.service';
import {
  coerceCustom,
  CUSTOM_PREFIX,
  fieldsFor,
  parseDate,
  parseIp,
  parseMoney,
  parsePhone,
  parseServiceType,
  parseTags,
  parseUsername,
  planKey,
  type CustomFieldDef,
  type CustomValue,
  type ImportMapping,
  type ImportPayload,
} from './import-fields';

export const DEFAULT_SOURCE = 'spreadsheet';
const LOOKUP_CHUNK = 1000;

export interface RowIssue {
  row: number;
  field: string | null;
  message: string;
}

export type PlanRow = typeof plans.$inferSelect;

export interface PlannedCustomer {
  row: number;
  fullName: string;
  phone: string;
  email: string | null;
  accountNumber: string | null;
  externalRef: string | null;
  address: string | null;
  area: string | null;
  notes: string | null;
  tags: string[];
  customFields: Record<string, CustomValue>;
  plan: PlanRow | null;
  expiresAt: Date | null;
  /** Positive: credit they hold. Negative: what they owe. */
  balance: number;
  service: { username: string; password: string | null; type: 'pppoe' | 'hotspot'; nasId: string; framedIp: string | null } | null;
}

export interface PlannedPayment {
  row: number;
  customerId: string;
  amount: number;
  paidAt: Date;
  method: string | null;
  reference: string | null;
  note: string | null;
  externalRef: string;
}

export interface Plan<T> {
  records: T[];
  skipped: RowIssue[];
  errors: RowIssue[];
  totalRows: number;
}

export interface PlanContext {
  tz: string;
  customDefs: CustomFieldDef[];
}


function columnReader(payload: ImportPayload) {
  const index = new Map<string, number>();
  payload.headers.forEach((h, i) => {
    if (!index.has(h)) index.set(h, i);
  });
  const missing = Object.entries(payload.mapping.columns).filter(([, h]) => !index.has(h));
  if (missing.length) throw unprocessable('MAPPING_COLUMN_MISSING', `Column "${missing[0][1]}" is not in the file`, { missing: missing.map(([f, h]) => ({ field: f, column: h })) });
  return (row: string[], field: string): string => {
    const h = payload.mapping.columns[field];
    if (h === undefined) return '';
    return (row[index.get(h)!] ?? '').trim();
  };
}

function requireMapped(payload: ImportPayload) {
  const missing = fieldsFor(payload.target).filter((f) => f.required && !payload.mapping.columns[f.key]);
  if (missing.length) throw unprocessable('MAPPING_INCOMPLETE', `Choose the column for ${missing.map((f) => f.label).join(' and ')}`, { fields: missing.map((f) => f.key) });
}

async function inChunks<T>(values: string[], fn: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < values.length; i += LOOKUP_CHUNK) out.push(...(await fn(values.slice(i, i + LOOKUP_CHUNK))));
  return out;
}

const isBlank = (row: string[]) => row.every((c) => !c || !c.trim());

// ---------------------------------------------------------------- customers

export async function planCustomers(tx: Tx, payload: ImportPayload, ctx: PlanContext): Promise<Plan<PlannedCustomer>> {
  requireMapped(payload);
  const m = payload.mapping;
  const get = columnReader(payload);
  const defsByKey = new Map(ctx.customDefs.map((d) => [d.key, d]));
  const unknownCustom = Object.keys(m.columns)
    .filter((k) => k.startsWith(CUSTOM_PREFIX))
    .map((k) => k.slice(CUSTOM_PREFIX.length))
    .filter((k) => !defsByKey.has(k));
  if (unknownCustom.length) throw unprocessable('MAPPING_UNKNOWN_FIELD', `There is no field "${unknownCustom[0]}". Create it under Custom fields first.`);
  const customKeys = Object.keys(m.columns).filter((k) => k.startsWith(CUSTOM_PREFIX)).map((k) => k.slice(CUSTOM_PREFIX.length));

  const planRows = await tx.select().from(plans).where(isNull(plans.deletedAt));
  const planById = new Map(planRows.map((p) => [p.id, p]));
  const planByName = new Map(planRows.map((p) => [planKey(p.name), p]));
  for (const id of Object.values(m.planMap)) if (!planById.has(id)) throw unprocessable('PLAN_NOT_FOUND', 'A package chosen in the mapping no longer exists');
  const planMap = new Map(Object.entries(m.planMap).map(([k, v]) => [planKey(k), planById.get(v)!]));
  const nasRows = await tx.select({ id: nasDevices.id, name: nasDevices.name }).from(nasDevices);
  const nasByName = new Map(nasRows.map((n) => [planKey(n.name), n.id]));
  if (m.defaultNasId && !nasRows.some((n) => n.id === m.defaultNasId)) throw unprocessable('NAS_NOT_FOUND', 'The default router no longer exists');

  const errors: RowIssue[] = [];
  const skipped: RowIssue[] = [];
  const drafts: PlannedCustomer[] = [];

  payload.rows.forEach((row, i) => {
    if (isBlank(row)) return;
    const line = i + payload.firstLine;
    const rowErrors: RowIssue[] = [];
    const fail = (field: string | null, message: string) => rowErrors.push({ row: line, field, message });

    const fullName = get(row, 'fullName').replace(/\s+/g, ' ');
    if (fullName.length < 2) fail('fullName', 'Name is missing');
    const phoneR = parsePhone(get(row, 'phone'));
    if (!phoneR.ok) fail('phone', get(row, 'phone') ? phoneR.message : 'Phone is missing');
    const emailRaw = get(row, 'email').toLowerCase();
    if (emailRaw && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) fail('email', `"${emailRaw.slice(0, 40)}" is not an email`);
    const accRaw = get(row, 'accountNumber').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (accRaw && accRaw.length > 10) fail('accountNumber', 'Account numbers can be at most 10 letters and digits');
    const externalRef = get(row, 'externalRef').slice(0, 80) || null;

    let plan: PlanRow | null = null;
    const planRaw = get(row, 'plan');
    if (planRaw) {
      plan = planMap.get(planKey(planRaw)) ?? planByName.get(planKey(planRaw)) ?? null;
      if (!plan) fail('plan', `Package "${planRaw.slice(0, 40)}" isn't one of yours: match it to a package`);
    }
    let expiresAt: Date | null = null;
    const expRaw = get(row, 'expiresAt');
    if (expRaw) {
      const d = parseDate(expRaw, m.dateFormat, ctx.tz, { endOfDay: true });
      if (!d.ok) fail('expiresAt', d.message);
      else expiresAt = d.value;
      if (d.ok && !plan) fail('plan', 'A paid-until date needs a package');
    }
    let balance = 0;
    const balRaw = get(row, 'balance');
    if (balRaw) {
      const b = parseMoney(balRaw);
      if (!b.ok) fail('balance', b.message);
      else balance = m.balanceMeaning === 'owed' ? -b.value : b.value;
    }

    let service: PlannedCustomer['service'] = null;
    const userRaw = get(row, 'username');
    if (userRaw) {
      const u = parseUsername(userRaw);
      if (!u.ok) fail('username', u.message);
      const typeRaw = get(row, 'serviceType');
      let type: 'pppoe' | 'hotspot' = plan?.kind === 'hotspot' ? 'hotspot' : m.defaultServiceType;
      if (typeRaw) {
        const t = parseServiceType(typeRaw);
        if (!t.ok) fail('serviceType', t.message);
        else type = t.value;
      }
      const routerRaw = get(row, 'router');
      const nasId = routerRaw ? nasByName.get(planKey(routerRaw)) : m.defaultNasId;
      if (!nasId) fail('router', routerRaw ? `Router "${routerRaw.slice(0, 40)}" isn't one of yours` : 'Choose the router these services connect through');
      let framedIp: string | null = null;
      const ipRaw = get(row, 'framedIp');
      if (ipRaw) {
        const ip = parseIp(ipRaw);
        if (!ip.ok) fail('framedIp', ip.message);
        else framedIp = ip.value;
      }
      const password = get(row, 'password').slice(0, 128) || null;
      if (u.ok && nasId) service = { username: u.value, password, type, nasId, framedIp };
    } else if (get(row, 'password') || get(row, 'framedIp')) {
      fail('username', 'A password or static IP needs a username');
    }

    let customFields: Record<string, CustomValue> = {};
    if (customKeys.length) {
      const values = Object.fromEntries(customKeys.map((k) => [k, get(row, `${CUSTOM_PREFIX}${k}`)]));
      try {
        customFields = applyCustomValues(
          ctx.customDefs.filter((d) => customKeys.includes(d.key) || d.required),
          values,
          {},
          (def, raw) => coerceCustom(def, raw, m.dateFormat, ctx.tz),
        );
      } catch (err) {
        const details = (err as { getResponse?: () => { details?: { errors?: { field: string; message: string }[] } } }).getResponse?.().details;
        for (const e of details?.errors ?? [{ field: 'custom', message: (err as Error).message }]) fail(`${CUSTOM_PREFIX}${e.field}`, e.message);
      }
    }

    if (rowErrors.length) {
      errors.push(...rowErrors);
      return;
    }
    drafts.push({
      row: line,
      fullName: fullName.slice(0, 120),
      phone: (phoneR as { value: string }).value,
      email: emailRaw || null,
      accountNumber: accRaw || null,
      externalRef,
      address: get(row, 'address').slice(0, 200) || null,
      area: get(row, 'area').slice(0, 100) || null,
      notes: get(row, 'notes').slice(0, 1000) || null,
      tags: parseTags(get(row, 'tags')),
      customFields,
      plan,
      expiresAt,
      balance,
      service,
    });
  });

  // Duplicates inside the file: the first wins, later ones are errors.
  const firstSeen = new Map<string, number>();
  const unique: PlannedCustomer[] = [];
  for (const d of drafts) {
    const keys: [string, string, string | null][] = [
      ['phone', 'phone', d.phone],
      ['email', 'email', d.email],
      ['accountNumber', 'account number', d.accountNumber],
      ['externalRef', 'old-system ID', d.externalRef],
      ['username', 'username', d.service ? d.service.username.toLowerCase() : null],
    ];
    const clash = keys.find(([f, , v]) => v && firstSeen.has(`${f}:${v}`));
    if (clash) {
      errors.push({ row: d.row, field: clash[0], message: `Same ${clash[1]} as row ${firstSeen.get(`${clash[0]}:${clash[2]}`)}` });
      continue;
    }
    for (const [f, , v] of keys) if (v) firstSeen.set(`${f}:${v}`, d.row);
    unique.push(d);
  }

  // Against what is already in NetPort.
  const source = m.sourceSystem ?? DEFAULT_SOURCE;
  const refs = unique.map((d) => d.externalRef).filter((v): v is string => !!v);
  const refHits = new Set(
    (await inChunks(refs, (c) => tx.select({ r: customers.externalRef }).from(customers).where(and(eq(customers.sourceSystem, source), inArray(customers.externalRef, c))))).map((x) => x.r),
  );
  const phoneHits = new Map(
    (await inChunks(unique.map((d) => d.phone), (c) => tx.select({ p: customers.phone, a: customers.accountNumber }).from(customers).where(inArray(customers.phone, c)))).map((x) => [x.p, x.a]),
  );
  const emails = unique.map((d) => d.email).filter((v): v is string => !!v);
  const emailHits = new Set((await inChunks(emails, (c) => tx.select({ e: sql<string>`lower(${customers.email})` }).from(customers).where(inArray(sql`lower(${customers.email})`, c)))).map((x) => x.e));
  const accs = unique.map((d) => d.accountNumber).filter((v): v is string => !!v);
  const accHits = new Set((await inChunks(accs, (c) => tx.select({ a: customers.accountNumber }).from(customers).where(inArray(customers.accountNumber, c)))).map((x) => x.a));
  const users = unique.map((d) => d.service?.username.toLowerCase()).filter((v): v is string => !!v);
  const userHits = new Set(
    (await inChunks(users, (c) => tx.select({ u: sql<string>`lower(${serviceAccounts.username})` }).from(serviceAccounts).where(inArray(sql`lower(${serviceAccounts.username})`, c)))).map((x) => x.u),
  );

  const records: PlannedCustomer[] = [];
  for (const d of unique) {
    if (d.externalRef && refHits.has(d.externalRef)) {
      skipped.push({ row: d.row, field: 'externalRef', message: 'Already imported' });
      continue;
    }
    if (phoneHits.has(d.phone)) {
      skipped.push({ row: d.row, field: 'phone', message: `Already a customer (${phoneHits.get(d.phone)})` });
      continue;
    }
    if (d.email && emailHits.has(d.email)) errors.push({ row: d.row, field: 'email', message: 'Another customer already has this email' });
    else if (d.accountNumber && accHits.has(d.accountNumber)) errors.push({ row: d.row, field: 'accountNumber', message: `Account number ${d.accountNumber} is taken` });
    else if (d.service && userHits.has(d.service.username.toLowerCase())) errors.push({ row: d.row, field: 'username', message: `Username "${d.service.username}" is taken` });
    else records.push(d);
  }
  errors.sort((a, b) => a.row - b.row);
  skipped.sort((a, b) => a.row - b.row);
  return { records, skipped, errors, totalRows: payload.rows.filter((r) => !isBlank(r)).length };
}

// ---------------------------------------------------------------- legacy payments

/** Stable id for a payment row without one, so importing the same file twice adds nothing. */
export const paymentFingerprint = (customerId: string, amount: number, paidAt: Date, reference: string | null) =>
  `h:${createHash('sha256').update(`${customerId}|${amount}|${paidAt.toISOString()}|${reference ?? ''}`).digest('hex').slice(0, 24)}`;

export async function planPayments(tx: Tx, payload: ImportPayload, ctx: PlanContext): Promise<Plan<PlannedPayment>> {
  requireMapped(payload);
  const m: ImportMapping = payload.mapping;
  const get = columnReader(payload);
  const source = m.sourceSystem ?? DEFAULT_SOURCE;

  // Resolve every customer reference in three batched lookups: account number, phone, old ID.
  const raw = payload.rows.map((r) => (isBlank(r) ? '' : get(r, 'customer')));
  const accs = [...new Set(raw.map((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '')).filter((v) => v && v.length <= 10))];
  const phones = [...new Set(raw.map((v) => parsePhone(v)).filter((p): p is { ok: true; value: string } => p.ok).map((p) => p.value))];
  const refs = [...new Set(raw.filter(Boolean))];
  const byAcc = new Map((await inChunks(accs, (c) => tx.select({ id: customers.id, k: customers.accountNumber }).from(customers).where(inArray(customers.accountNumber, c)))).map((x) => [x.k, x.id]));
  const byPhone = new Map((await inChunks(phones, (c) => tx.select({ id: customers.id, k: customers.phone }).from(customers).where(inArray(customers.phone, c)))).map((x) => [x.k, x.id]));
  const byRef = new Map(
    (await inChunks(refs, (c) => tx.select({ id: customers.id, k: customers.externalRef }).from(customers).where(and(eq(customers.sourceSystem, source), inArray(customers.externalRef, c))))).map((x) => [x.k!, x.id]),
  );

  const records: PlannedPayment[] = [];
  const errors: RowIssue[] = [];
  const seen = new Map<string, number>();
  payload.rows.forEach((row, i) => {
    if (isBlank(row)) return;
    const line = i + payload.firstLine;
    const rowErrors: RowIssue[] = [];
    const fail = (field: string, message: string) => rowErrors.push({ row: line, field, message });
    const who = raw[i];
    const phone = parsePhone(who);
    const customerId = byRef.get(who) ?? byAcc.get(who.toUpperCase().replace(/[^A-Z0-9]/g, '')) ?? (phone.ok ? byPhone.get(phone.value) : undefined);
    if (!customerId) fail('customer', who ? `No customer "${who.slice(0, 40)}" (import customers first)` : 'Customer is missing');
    const amount = parseMoney(get(row, 'amount'));
    if (!amount.ok) fail('amount', amount.message);
    else if (amount.value <= 0) fail('amount', 'Amount must be above zero');
    const paidAt = parseDate(get(row, 'paidAt'), m.dateFormat, ctx.tz);
    if (!paidAt.ok) fail('paidAt', paidAt.message);
    else if (paidAt.value.getTime() > Date.now() + 86_400_000) fail('paidAt', 'Date is in the future');
    if (rowErrors.length) {
      errors.push(...rowErrors);
      return;
    }
    const reference = get(row, 'reference').slice(0, 80) || null;
    const p = { amount: (amount as { value: number }).value, paidAt: (paidAt as { value: Date }).value };
    const externalRef = get(row, 'externalRef').slice(0, 80) || paymentFingerprint(customerId!, p.amount, p.paidAt, reference);
    if (seen.has(externalRef)) {
      errors.push({ row: line, field: 'externalRef', message: `Same payment as row ${seen.get(externalRef)}` });
      return;
    }
    seen.set(externalRef, line);
    records.push({ row: line, customerId: customerId!, ...p, method: get(row, 'method').slice(0, 40) || null, reference, note: get(row, 'note').slice(0, 300) || null, externalRef });
  });
  return { records, skipped: [], errors, totalRows: payload.rows.filter((r) => !isBlank(r)).length };
}
