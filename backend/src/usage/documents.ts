import { A4, PdfDocument, rgb } from '../common/pdf';
import type { SessionDto } from './usage.service';

const TZ = 'Africa/Nairobi';
const MUTED = [0.42, 0.42, 0.42] as const;
const INK = [0.1, 0.1, 0.1] as const;
const MARGIN = 48;

const dateTime = new Intl.DateTimeFormat('en-KE', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const dateOnly = new Intl.DateTimeFormat('en-KE', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' });

export const fmtDateTime = (d: Date | string) => dateTime.format(new Date(d));
export const fmtDate = (d: Date | string) => dateOnly.format(new Date(d));
export const fmtKes = (n: number) => `KES ${n.toLocaleString('en-KE')}`;

export function fmtBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function fmtDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return h ? `${h}h ${m}m` : `${m}m`;
}

interface Branding {
  ispName: string;
  color: string;
  supportPhone: string | null;
  supportEmail: string | null;
}

function letterhead(doc: PdfDocument, b: Branding, title: string) {
  doc.rect(0, 0, A4.width, 6, rgb(b.color));
  doc.text(MARGIN, 52, b.ispName, { size: 18, bold: true, color: rgb(b.color) });
  doc.text(A4.width - MARGIN, 52, title, { size: 12, bold: true, align: 'right' });
  const contact = [b.supportPhone, b.supportEmail].filter(Boolean).join('  ·  ');
  if (contact) doc.text(MARGIN, 68, contact, { size: 9, color: MUTED });
  doc.line(MARGIN, 80, A4.width - MARGIN, 80);
}

function footer(doc: PdfDocument, text: string) {
  doc.line(MARGIN, A4.height - 52, A4.width - MARGIN, A4.height - 52);
  doc.text(MARGIN, A4.height - 38, text, { size: 8, color: MUTED });
  doc.text(A4.width - MARGIN, A4.height - 38, `Page ${doc.pageCount}`, { size: 8, color: MUTED, align: 'right' });
}

export interface ReceiptData extends Branding {
  customerName: string;
  accountNumber: string;
  amount: number;
  paidAt: Date;
  method: string;
  reference: string;
  receiptNo: string;
  description: string;
  phone: string | null;
  reversed: boolean;
}

/** §20: branded receipt, "not a tax invoice" until eTIMS (decision C4). */
export function renderReceiptPdf(d: ReceiptData): Buffer {
  const doc = new PdfDocument({ title: `Receipt ${d.receiptNo}`, author: d.ispName });
  letterhead(doc, d, 'PAYMENT RECEIPT');
  let y = 116;
  const row = (label: string, value: string) => {
    doc.text(MARGIN, y, label, { size: 10, color: MUTED });
    doc.text(MARGIN + 150, y, doc.fit(value, A4.width - MARGIN * 2 - 150, 10), { size: 10 });
    y += 20;
  };
  row('Receipt number', d.receiptNo);
  row('Date', fmtDateTime(d.paidAt));
  row('Received from', d.customerName);
  if (d.accountNumber) row('Account number', d.accountNumber);
  row('Paid with', d.method);
  row('Transaction code', d.reference);
  if (d.phone) row('Phone', maskPhone(d.phone));
  if (d.description) row('For', d.description);
  y += 10;
  doc.rect(MARGIN, y, A4.width - MARGIN * 2, 44, [0.96, 0.96, 0.95]);
  doc.text(MARGIN + 14, y + 27, 'Amount received', { size: 11, color: MUTED });
  doc.text(A4.width - MARGIN - 14, y + 28, fmtKes(d.amount), { size: 16, bold: true, align: 'right', color: INK });
  y += 70;
  if (d.reversed) {
    doc.text(MARGIN, y, 'This payment was later reversed and is no longer on the account.', { size: 10, bold: true, color: [0.75, 0.15, 0.15] });
    y += 20;
  }
  doc.text(MARGIN, y, 'This is a payment receipt, not a tax invoice.', { size: 9, color: MUTED });
  footer(doc, `${d.ispName} · Receipt ${d.receiptNo}`);
  return doc.toBuffer();
}

export interface StatementData extends Branding {
  customerName: string;
  accountNumber: string;
  from: Date;
  to: Date;
  sessions: SessionDto[];
  payments: { at: string; amount: number; method: string; reference: string; status: string }[];
  /** What was on the account when the period began, and every change since with the balance after it. */
  openingBalance: number;
  account: { at: string; what: string; amount: number; balance: number }[];
  truncated: boolean;
}

/** §20: free detailed usage breakdown (sessions + payments) for any period. */
export function renderStatementPdf(d: StatementData): Buffer {
  const doc = new PdfDocument({ title: `Statement ${d.accountNumber}`, author: d.ispName });
  const bottom = A4.height - 70;
  const foot = `${d.ispName} · Statement for ${d.accountNumber} · ${fmtDate(d.from)} to ${fmtDate(d.to)}`;
  letterhead(doc, d, 'ACCOUNT STATEMENT');
  let y = 108;
  doc.text(MARGIN, y, d.customerName, { size: 12, bold: true });
  doc.text(MARGIN, y + 16, `Account ${d.accountNumber}  ·  ${fmtDate(d.from)} to ${fmtDate(d.to)}`, { size: 9, color: MUTED });
  y += 44;

  const down = d.sessions.reduce((a, s) => a + s.downloadBytes, 0);
  const up = d.sessions.reduce((a, s) => a + s.uploadBytes, 0);
  const secs = d.sessions.reduce((a, s) => a + s.durationSeconds, 0);
  const paid = d.payments.filter((p) => p.status === 'success').reduce((a, p) => a + p.amount, 0);
  const tiles: [string, string][] = [
    ['Sessions', String(d.sessions.length)],
    ['Online time', fmtDuration(secs)],
    ['Downloaded', fmtBytes(down)],
    ['Uploaded', fmtBytes(up)],
    ['Paid', fmtKes(paid)],
  ];
  const tw = (A4.width - MARGIN * 2) / tiles.length;
  tiles.forEach(([label, value], i) => {
    doc.text(MARGIN + i * tw, y, label, { size: 8, color: MUTED });
    doc.text(MARGIN + i * tw, y + 16, value, { size: 12, bold: true });
  });
  y += 40;

  const newPage = () => {
    footer(doc, foot);
    doc.addPage();
    y = 60;
  };
  const table = (title: string, cols: { label: string; x: number; w: number; right?: boolean }[], rows: string[][], empty: string) => {
    if (y > bottom - 60) newPage();
    doc.text(MARGIN, y, title, { size: 11, bold: true });
    y += 18;
    const head = () => {
      for (const c of cols) doc.text(c.right ? c.x + c.w : c.x, y, c.label, { size: 8, bold: true, color: MUTED, align: c.right ? 'right' : 'left' });
      doc.line(MARGIN, y + 5, A4.width - MARGIN, y + 5);
      y += 17;
    };
    head();
    if (!rows.length) {
      doc.text(MARGIN, y, empty, { size: 9, color: MUTED });
      y += 22;
      return;
    }
    for (const r of rows) {
      if (y > bottom) {
        newPage();
        head();
      }
      cols.forEach((c, i) => doc.text(c.right ? c.x + c.w : c.x, y, doc.fit(r[i] ?? '', c.w - 4, 8), { size: 8, align: c.right ? 'right' : 'left' }));
      y += 14;
    }
    y += 14;
  };

  table(
    'Payments',
    [
      { label: 'Date', x: MARGIN, w: 110 },
      { label: 'Method', x: MARGIN + 110, w: 140 },
      { label: 'Transaction code', x: MARGIN + 250, w: 130 },
      { label: 'Status', x: MARGIN + 380, w: 60 },
      { label: 'Amount', x: MARGIN + 440, w: 59, right: true },
    ],
    d.payments.map((p) => [fmtDateTime(p.at), p.method, p.reference, p.status === 'success' ? 'Received' : 'Reversed', fmtKes(p.amount)]),
    'No payments in this period.',
  );
  table(
    `Your account (${fmtKes(d.openingBalance)} at the start, ${fmtKes(d.account.at(-1)?.balance ?? d.openingBalance)} at the end)`,
    [
      { label: 'Date', x: MARGIN, w: 110 },
      { label: 'What', x: MARGIN + 110, w: 245 },
      { label: 'In or out', x: MARGIN + 355, w: 70, right: true },
      { label: 'Balance', x: MARGIN + 429, w: 70, right: true },
    ],
    d.account.map((l) => [fmtDateTime(l.at), l.what, `${l.amount < 0 ? '-' : '+'}${fmtKes(Math.abs(l.amount))}`, fmtKes(l.balance)]),
    'Nothing changed in this period.',
  );
  table(
    'Sessions',
    [
      { label: 'Started', x: MARGIN, w: 92 },
      { label: 'Duration', x: MARGIN + 92, w: 52 },
      { label: 'Down', x: MARGIN + 144, w: 52, right: true },
      { label: 'Up', x: MARGIN + 200, w: 48, right: true },
      { label: 'Where', x: MARGIN + 256, w: 100 },
      { label: 'Ended because', x: MARGIN + 356, w: 143 },
    ],
    d.sessions.map((s) => [
      fmtDateTime(s.startedAt),
      fmtDuration(s.durationSeconds),
      fmtBytes(s.downloadBytes),
      fmtBytes(s.uploadBytes),
      s.site ? `${s.site} · ${s.router}` : s.router,
      s.disconnectReason ?? (s.live ? 'Still connected' : ''),
    ]),
    'No sessions in this period.',
  );
  if (d.truncated) doc.text(MARGIN, y, 'This statement lists the first 20,000 sessions; download the CSV for a shorter period to see the rest.', { size: 8, color: MUTED });
  footer(doc, foot);
  return doc.toBuffer();
}

export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return d.length < 7 ? '***' : `${d.slice(0, 4)}***${d.slice(-3)}`;
}
