/**
 * Reads a customer list the ISP exported from their old system (CSV or Excel) into
 * header + rows of strings, entirely in the browser. Only the columns they map are sent on.
 * Excel dates stay as serial numbers; the server understands those.
 */
import { unzipSync, strFromU8 } from "fflate";

export const MAX_ROWS = 10_000;
export const MAX_COLUMNS = 80;
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_CELL = 2000;
/** Unpacked size of one part of a workbook: a small file can hold gigabytes. */
const MAX_UNPACKED = 120 * 1024 * 1024;

export interface Sheet {
  headers: string[];
  rows: string[][];
  /** Rows beyond MAX_ROWS that were left out. */
  truncated: number;
  /** Spreadsheet line number of rows[0] (header lines may not start at line 1). */
  firstLine: number;
}

export class SpreadsheetError extends Error {}

// ---------------------------------------------------------------- CSV

/** RFC 4180 with the delimiter detected from the header line (`,` `;` or tab). */
export function parseCsvText(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const delim = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------- XLSX

const colIndex = (ref: string) => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const xml = (s: string) => new DOMParser().parseFromString(s, "application/xml");
const byTag = (el: Document | Element, tag: string) => Array.from(el.getElementsByTagNameNS("*", tag));
const textOf = (el: Element) => byTag(el, "t").map((t) => t.textContent ?? "").join("");

/** First worksheet of an .xlsx workbook. */
export function parseXlsx(bytes: Uint8Array): string[][] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => {
      if (f.originalSize > MAX_UNPACKED) throw new SpreadsheetError("This workbook is too large to open here. Save the sheet as CSV and try again.");
      return f.name.startsWith("xl/") && f.name.endsWith(".xml") || f.name.endsWith(".rels");
    } });
  } catch (e) {
    if (e instanceof SpreadsheetError) throw e;
    throw new SpreadsheetError("This file isn't a readable Excel workbook. Save it as .xlsx or CSV and try again.");
  }
  const read = (name: string) => (files[name] ? strFromU8(files[name]) : null);

  // The first sheet in workbook order (not necessarily sheet1.xml).
  let sheetPath = "xl/worksheets/sheet1.xml";
  const wb = read("xl/workbook.xml");
  const rels = read("xl/_rels/workbook.xml.rels");
  if (wb && rels) {
    const first = byTag(xml(wb), "sheet")[0];
    const rid = first?.getAttribute("r:id") ?? first?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    const target = byTag(xml(rels), "Relationship").find((r) => r.getAttribute("Id") === rid)?.getAttribute("Target");
    if (target) sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
  }
  const sheet = read(sheetPath);
  if (!sheet) throw new SpreadsheetError("No worksheet found in this workbook.");

  const sharedXml = read("xl/sharedStrings.xml");
  const shared = sharedXml ? byTag(xml(sharedXml), "si").map(textOf) : [];

  const out: string[][] = [];
  for (const r of byTag(xml(sheet), "row")) {
    const rowNo = Number(r.getAttribute("r")) || out.length + 1;
    while (out.length < rowNo - 1) out.push([]);
    const cells: string[] = [];
    byTag(r, "c").forEach((c, i) => {
      const ref = c.getAttribute("r");
      const idx = ref ? colIndex(ref) : i;
      if (idx >= MAX_COLUMNS) return;
      const type = c.getAttribute("t");
      const v = byTag(c, "v")[0]?.textContent ?? "";
      let value: string;
      if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = textOf(c);
      else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
      else if (type === "e") value = "";
      else value = v;
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
    });
    out.push(cells);
  }
  return out;
}

// ---------------------------------------------------------------- both

/** Header row: trimmed, blanks named by column, duplicates made unique. */
function normaliseHeaders(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    const base = h.replace(/\s+/g, " ").trim().slice(0, 100) || `Column ${i + 1}`;
    const n = (seen.get(base.toLowerCase()) ?? 0) + 1;
    seen.set(base.toLowerCase(), n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

export function toSheet(grid: string[][]): Sheet {
  const isBlank = (r: string[]) => r.every((c) => !c?.trim());
  const start = grid.findIndex((r) => !isBlank(r));
  if (start < 0) throw new SpreadsheetError("The file is empty.");
  const width = Math.min(MAX_COLUMNS, Math.max(...grid.slice(start, start + 50).map((r) => r.length)));
  const headers = normaliseHeaders(Array.from({ length: width }, (_, i) => grid[start][i] ?? ""));
  const body = grid.slice(start + 1);
  while (body.length && isBlank(body[body.length - 1])) body.pop();
  if (!body.length) throw new SpreadsheetError("The file has a header row but no customers under it.");
  const rows = body.slice(0, MAX_ROWS).map((r) => Array.from({ length: width }, (_, i) => (r[i] ?? "").slice(0, MAX_CELL)));
  return { headers, rows, truncated: Math.max(0, body.length - MAX_ROWS), firstLine: start + 2 };
}

export async function readSpreadsheet(file: File): Promise<Sheet> {
  if (file.size > MAX_BYTES) throw new SpreadsheetError("That file is over 15 MB. Split it into smaller files.");
  const name = file.name.toLowerCase();
  if (name.endsWith(".xls")) throw new SpreadsheetError("Old .xls files aren't supported. In Excel choose File → Save As → .xlsx (or CSV).");
  const bytes = new Uint8Array(await file.arrayBuffer());
  // .xlsx is a zip ("PK"); anything else is treated as text.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return toSheet(parseXlsx(bytes));
  return toSheet(parseCsvText(new TextDecoder("utf-8").decode(bytes)));
}

/** Only the mapped columns travel to the server: less data, and nothing they didn't choose to share. */
export function pickColumns(sheet: Sheet, columns: Record<string, string>): { headers: string[]; rows: string[][] } {
  const headers = [...new Set(Object.values(columns))].filter((h) => sheet.headers.includes(h));
  const idx = headers.map((h) => sheet.headers.indexOf(h));
  return { headers, rows: sheet.rows.map((r) => idx.map((i) => r[i] ?? "")) };
}

// ---------------------------------------------------------------- statements

/** What the server takes in one upload. */
const MAX_STATEMENT_BYTES = 5_000_000;
const startsWith = (b: Uint8Array, ...head: number[]) => head.every((v, i) => b[i] === v);
const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

const tooLarge = () => new SpreadsheetError("This statement is over 5 MB. Download a shorter period and upload it in parts.");
/** For text from a workbook or pasted in. */
export function checkStatementSize(text: string): void {
  if (new Blob([text]).size > MAX_STATEMENT_BYTES) throw tooLarge();
}

/**
 * An M-Pesa or bank statement as CSV text. Every line stays where it was, so the line numbers in
 * messages are the ones in the file. The server finds the heading row and reads the columns.
 */
export async function readStatement(file: File): Promise<string> {
  if (file.size > MAX_STATEMENT_BYTES) throw tooLarge();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) throw new SpreadsheetError("The file is empty.");
  if (startsWith(bytes, 0x25, 0x50, 0x44, 0x46)) throw new SpreadsheetError("This is a PDF. On the M-Pesa portal, download the statement as Excel or CSV and choose that file.");
  // Excel wraps a workbook with a password in its old file format, so the two look alike from outside.
  if (startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0)) {
    throw new SpreadsheetError(
      file.name.toLowerCase().endsWith(".xls")
        ? "Old .xls files cannot be read. Open it in Excel, choose File, Save As, and pick .xlsx or CSV."
        : "This file has a password. Open it in Excel, save a copy without the password, and choose the copy.",
    );
  }
  let text: string;
  if (startsWith(bytes, 0x50, 0x4b)) text = parseXlsx(bytes).map((r) => Array.from(r, (c) => csvCell(c ?? "")).join(",")).join("\n");
  else {
    const utf16 = startsWith(bytes, 0xff, 0xfe) ? "utf-16le" : startsWith(bytes, 0xfe, 0xff) ? "utf-16be" : "utf-8";
    text = new TextDecoder(utf16).decode(bytes);
    if (text.includes("\u0000")) throw new SpreadsheetError("This is not a statement. Choose the CSV or Excel file you downloaded from M-Pesa or your bank.");
  }
  if (!text.trim()) throw new SpreadsheetError("The file is empty.");
  checkStatementSize(text);
  return text;
}
