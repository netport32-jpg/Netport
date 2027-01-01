import { createHash } from 'node:crypto';
import { parseCsv } from '../common/csv';
import { badRequest } from '../common/errors';
import { parseDate, type DateFormat } from '../imports/import-fields';
import { splitAmount } from './payment-ledger.service';

/** Lines with money in that one import takes. More than that is several files. */
export const MAX_STATEMENT_LINES = 5_000;
const MAX_CHARS = 5_000_000;
const MAX_CENTS = 1_000_000_000;
const TZ = 'Africa/Nairobi';

/** One line with money in. */
export interface StatementRow {
  line: number;
  code: string;
  /** Whole shillings; `cents` is the exact amount. */
  amount: number;
  cents: number;
  accountRef: string;
  paidAt: Date | null;
  payer: string | null;
}

export interface StatementProblem {
  line: number;
  code: string | null;
  message: string;
}

export interface ParsedStatement {
  /** SHA-256 of the rows, so a file and the same text pasted count as one. */
  hash: string;
  rows: StatementRow[];
  errors: StatementProblem[];
  /** Money out, fees, failed and empty lines. */
  ignored: number;
  /** First and last moment in the file, money out included. */
  from: Date | null;
  to: Date | null;
  /** Everything above the heading row: it names the Paybill or Till. */
  preamble: string[];
}

/** Best name first. */
const COLUMNS = {
  code: ['receipt no.', 'receipt no', 'receipt', 'mpesa receipt', 'transaction id', 'trans id', 'transid', 'transaction reference', 'reference no', 'reference'],
  amount: ['paid in', 'money in', 'credit', 'credit amount', 'trans amount', 'amount'],
  out: ['withdrawn', 'paid out', 'money out', 'debit', 'debit amount'],
  /** Banks with one amount column say here which way the money went. */
  side: ['dr/cr', 'cr/dr', 'debit/credit', 'credit/debit', 'transaction type', 'type'],
  accountRef: ['a/c no.', 'a/c no', 'account no', 'account number', 'account', 'bill ref number', 'billrefnumber', 'account reference'],
  paidAt: ['completion time', 'initiation time', 'transaction date', 'trans time', 'paid at', 'date', 'value date'],
  payer: ['other party info', 'customer name', 'payer', 'name', 'details'],
  details: ['details', 'description', 'narration', 'particulars'],
  status: ['transaction status', 'status'],
} as const;

const DONE = ['completed', 'complete', 'success', 'successful', 'posted', 'paid', ''];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const heading = (s: string) => clean(s).toLowerCase();
const isCodeHeading = (c: string) => (COLUMNS.code as readonly string[]).includes(heading(c));
const isAmountHeading = (c: string) => (COLUMNS.amount as readonly string[]).includes(heading(c));

/** The comma, semicolon or tab that splits the heading row; lines above it may use none. */
function readTable(text: string): { table: string[][]; head: number } {
  let codeOnly: { table: string[][]; head: number } | null = null;
  for (const delimiter of [',', ';', '\t']) {
    const table = parseCsv(text, { delimiter, keepBlank: true });
    const head = table.findIndex((r) => r.some(isCodeHeading) && r.some(isAmountHeading));
    if (head >= 0) return { table, head };
    const only = table.findIndex((r) => r.some(isCodeHeading));
    if (only >= 0) codeOnly ??= { table, head: only };
  }
  if (codeOnly) throw badRequest('STATEMENT_HEADER_NOT_FOUND', 'This file has no "Paid In" or "Amount" column, so we cannot see the payments in it.');
  throw badRequest('STATEMENT_HEADER_NOT_FOUND', 'This does not look like an M-Pesa or bank statement. It needs a heading row with "Receipt No." and "Paid In" (or "Reference" and "Amount").');
}

/** Cents, null when the cell is empty, or a problem. `1,250.50`, `KES 200` and Excel's `1.5E3` are amounts. */
function readAmount(raw: string): { cents: number | null; bad?: boolean } {
  let s = raw.replace(/^(kes|kshs?|sh)\.?\s*/i, '').replace(/\s/g, '');
  if (!s || s === '-') return { cents: null };
  const negative = /^\(.*\)$/.test(s) || s.startsWith('-');
  s = s.replace(/^[-+(]+|\)$/g, '');
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return { cents: null, bad: true };
  const { cents } = splitAmount(s.replace(/,/g, ''));
  return Number.isSafeInteger(cents) ? { cents: negative ? -cents : cents } : { cents: null, bad: true };
}

/** `31-Dec-2026` as numbers, and seconds without their fraction. */
const plainDate = (s: string) =>
  s.replace(/^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s-](\d{2,4})/, (all, d: string, m: string, y: string) => {
    const i = MONTHS.indexOf(m.toLowerCase());
    return i < 0 ? all : `${d}/${i + 1}/${y}`;
  }).replace(/(:\d{2})\.\d+$/, '$1');

/** Day first unless the file proves the opposite: some line has a second number over 12 and none a first one. */
function dateOrder(cells: string[]): DateFormat {
  let first = false;
  let second = false;
  for (const c of cells) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec(c);
    if (!m) continue;
    if (Number(m[1]) > 12) first = true;
    if (Number(m[2]) > 12) second = true;
  }
  return second && !first ? 'mdy' : 'dmy';
}

/** Reads an M-Pesa portal or bank statement given as text. Changes nothing and never guesses an amount or a date. */
export function parseStatement(csv: string, now = new Date()): ParsedStatement {
  if (csv.length > MAX_CHARS) throw badRequest('STATEMENT_TOO_LARGE', 'This statement is over 5 MB. Download a shorter period and upload it in parts.');
  const { table, head } = readTable(csv.replace(/^\uFEFF/, ''));
  const names = table[head].map(heading);
  const at = (k: keyof typeof COLUMNS) => COLUMNS[k].map((n) => names.indexOf(n)).find((i) => i >= 0) ?? -1;
  const col = Object.fromEntries(Object.keys(COLUMNS).map((k) => [k, at(k as keyof typeof COLUMNS)])) as Record<keyof typeof COLUMNS, number>;
  const body = table.slice(head + 1);
  const cell = (r: string[], k: keyof typeof COLUMNS) => (col[k] >= 0 ? clean(r[col[k]]) : '');
  const order = dateOrder(body.map((r) => plainDate(cell(r, 'paidAt'))));

  const out: ParsedStatement = { hash: '', rows: [], errors: [], ignored: 0, from: null, to: null, preamble: table.slice(0, head).flat().map(clean).filter(Boolean) };
  const seen = new Map<string, number>();
  let timed = false;
  body.forEach((r, i) => {
    if (r.every((c) => !clean(c))) return;
    const line = head + i + 2;
    const code = cell(r, 'code').replace(/\s/g, '').toUpperCase();
    const rawDate = cell(r, 'paidAt');
    const date = rawDate ? parseDate(plainDate(rawDate), order, TZ) : null;
    const paidAt = date?.ok ? date.value : null;
    if (paidAt && paidAt.getTime() < now.getTime() + 86_400_000) {
      if (!out.from || paidAt < out.from) out.from = paidAt;
      if (!out.to || paidAt > out.to) out.to = paidAt;
      timed ||= (paidAt.getTime() + 3 * 3_600_000) % 86_400_000 !== 0;
    }

    const paidIn = readAmount(cell(r, 'amount'));
    const paidOut = readAmount(cell(r, 'out'));
    const isOut = /^(dr|d|debit|withdrawal|paid out)\b/i.test(cell(r, 'side'));
    const noMoneyIn = !paidIn.bad && (paidIn.cents ?? 0) <= 0;
    // A total at the bottom has an amount and no code; fees and transfers out share the code of a payment.
    if (!code || isOut || noMoneyIn || !DONE.includes(cell(r, 'status').toLowerCase())) {
      out.ignored++;
      return;
    }
    const problem = (message: string) => out.errors.push({ line, code: code.slice(0, 60), message });
    if (paidIn.bad || paidOut.bad) return problem('The amount on this line cannot be read.');
    if ((paidOut.cents ?? 0) !== 0) return problem('This line has money in and money out. Please check it.');
    if (paidIn.cents! > MAX_CENTS) return problem('The amount on this line is too large.');
    if (/^\d(\.\d+)?E\+\d+$/.test(code)) return problem('Excel changed this code to a rounded number. Download the statement again and do not save it in Excel first.');
    if (code.length > 60) return problem('The code on this line is too long.');
    if (date && !date.ok) return problem('The date on this line cannot be read. Use day/month/year.');
    if (paidAt && paidAt.getTime() > now.getTime() + 86_400_000) return problem('The date on this line is in the future.');
    const before = seen.get(code);
    if (before) return problem(`The same code is on line ${before}. Only the first one is used.`);
    seen.set(code, line);

    const named = /\bacc(?:ount)?\.?\s*(?:no\.?|number)?\s*[:-]?\s*([a-z0-9][a-z0-9-]*)$/i.exec(cell(r, 'details'))?.[1] ?? '';
    const { amount, cents } = splitAmount(paidIn.cents! / 100);
    out.rows.push({ line, code, amount, cents, accountRef: cell(r, 'accountRef') || named, paidAt, payer: cell(r, 'payer') || null });
  });
  // A bank that gives only dates means the whole of the last day.
  if (out.to && !timed) out.to = new Date(out.to.getTime() + 86_400_000 - 1000);
  if (out.rows.length > MAX_STATEMENT_LINES) {
    throw badRequest('STATEMENT_TOO_LONG', `This statement has ${out.rows.length.toLocaleString('en-KE')} payments. One upload takes ${MAX_STATEMENT_LINES.toLocaleString('en-KE')}: download a shorter period and upload it in parts.`);
  }
  if (!out.rows.length && !out.errors.length) throw badRequest('STATEMENT_EMPTY', 'There are no payments in this statement: no line has money in.');
  out.hash = createHash('sha256').update(JSON.stringify(table.map((r) => r.map(clean)).filter((r) => r.some(Boolean)))).digest('hex');
  return out;
}
