import { beforeAll, describe, expect, it } from "vitest";
import { strToU8 as nodeStrToU8, zipSync } from "fflate";
import { parseCsvText, parseXlsx, pickColumns, readSpreadsheet, readStatement, SpreadsheetError, toSheet } from "./spreadsheet";

// jsdom quirks (browsers have neither): TextEncoder bytes come from another realm, and File has no arrayBuffer().
const strToU8 = (s: string) => Uint8Array.from(nodeStrToU8(s));
beforeAll(() => {
  if (!File.prototype.arrayBuffer) {
    File.prototype.arrayBuffer = function (this: File) {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as ArrayBuffer);
        r.onerror = () => reject(r.error);
        r.readAsArrayBuffer(this);
      });
    };
  }
});

const xlsx = (sheetXml: string, shared: string[] = []) =>
  zipSync({
    "xl/workbook.xml": strToU8(
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Clients" sheetId="1" r:id="rId7"/></sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="worksheet" Target="worksheets/clients.xml"/></Relationships>`,
    ),
    "xl/sharedStrings.xml": strToU8(`<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${shared.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`),
    "xl/worksheets/clients.xml": strToU8(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetXml}</sheetData></worksheet>`),
  });

describe("parseCsvText", () => {
  it("handles BOM, quotes, escaped quotes, CRLF and commas inside cells", () => {
    expect(parseCsvText('﻿Name,Balance\r\n"Doe, Jane","1,500"\r\n"Jo ""JJ""",0\r\n')).toEqual([
      ["Name", "Balance"],
      ["Doe, Jane", "1,500"],
      ['Jo "JJ"', "0"],
    ]);
  });

  it("detects semicolon and tab separated exports", () => {
    expect(parseCsvText("Name;Phone\nJane;0712345678")).toEqual([["Name", "Phone"], ["Jane", "0712345678"]]);
    expect(parseCsvText("Name\tPhone\nJane\t0712345678\n")).toEqual([["Name", "Phone"], ["Jane", "0712345678"]]);
  });
});

describe("parseXlsx", () => {
  it("reads the first sheet in workbook order, with shared, inline, number and boolean cells, and gaps", () => {
    const grid = parseXlsx(
      xlsx(
        `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Active</t></is></c></row>` +
          `<row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><v>712345678</v></c><c r="C3"><v>46022</v></c><c r="D3" t="b"><v>1</v></c></row>`,
        ["Name", "Phone", "Jane &amp; Co"],
      ),
    );
    expect(grid).toEqual([["Name", "Phone", "", "Active"], [], ["Jane & Co", "712345678", "46022", "TRUE"]]);
  });

  it("explains a file that isn't a workbook", () => {
    expect(() => parseXlsx(new Uint8Array([0x50, 0x4b, 1, 2, 3]))).toThrow(SpreadsheetError);
  });
});

describe("toSheet", () => {
  it("skips leading blank lines, names and de-duplicates headers, drops trailing blanks, and records the first data line", () => {
    const s = toSheet([[], ["", ""], ["Phone", "", "phone ", "Name"], ["0712", "x", "0733", "Jane"], ["", "", "", ""]]);
    expect(s.headers).toEqual(["Phone", "Column 2", "phone (2)", "Name"]);
    expect(s.rows).toEqual([["0712", "x", "0733", "Jane"]]);
    expect(s.firstLine).toBe(4);
  });

  it("refuses an empty file or one with only headers", () => {
    expect(() => toSheet([[""]])).toThrow("empty");
    expect(() => toSheet([["Name", "Phone"]])).toThrow("no customers");
  });
});

describe("readSpreadsheet + pickColumns", () => {
  it("reads CSV and xlsx files and sends only the mapped columns", async () => {
    const csv = await readSpreadsheet(new File(["Name,Phone,Secret notes\nJane,0712345678,do not share\n"], "list.csv", { type: "text/csv" }));
    expect(pickColumns(csv, { fullName: "Name", phone: "Phone" })).toEqual({ headers: ["Name", "Phone"], rows: [["Jane", "0712345678"]] });

    const book = await readSpreadsheet(new File([xlsx(`<row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Jane</t></is></c></row>`)], "list.xlsx"));
    expect(book.rows).toEqual([["Jane"]]);
  });

  it("refuses old .xls files with a way forward", async () => {
    await expect(readSpreadsheet(new File(["x"], "old.xls"))).rejects.toThrow(/Save As/);
  });
});

describe("readStatement", () => {
  const file = (body: BlobPart, name: string) => new File([body], name);
  it("keeps every line of an Excel statement in its place, and quotes what needs it", async () => {
    const bytes = xlsx(
      '<row r="1"><c r="A1" t="inlineStr"><is><t>MY ISP</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Receipt No.</t></is></c><c r="B3" t="inlineStr"><is><t>Paid In</t></is></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>T1</t></is></c><c r="B4" t="inlineStr"><is><t>1,500.00</t></is></c></row>',
    );
    expect(await readStatement(file(bytes as BlobPart, "s.xlsx"))).toBe('MY ISP\n\nReceipt No.,Paid In\nT1,"1,500.00"');
  });
  it("says what to do with a PDF, a password, an old .xls, a picture, an empty and a huge file", async () => {
    const ole = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 1]);
    await expect(readStatement(file("%PDF-1.7", "s.pdf"))).rejects.toThrow(/PDF/);
    await expect(readStatement(file(ole, "s.xlsx"))).rejects.toThrow(/password/);
    await expect(readStatement(file(ole, "s.xls"))).rejects.toThrow(/Old \.xls/);
    await expect(readStatement(file(Uint8Array.from([0x89, 0x50, 0, 0, 1]), "s.csv"))).rejects.toThrow(/not a statement/);
    await expect(readStatement(file("", "s.csv"))).rejects.toThrow(/empty/);
    await expect(readStatement(file("a".repeat(5_000_001), "s.csv"))).rejects.toThrow(/5 MB/);
  });
  it("reads text that Excel saved as Unicode", async () => {
    const text = "\uFEFFReceipt No.\tPaid In";
    const bytes = Uint8Array.from([...text].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]));
    expect(await readStatement(file(bytes, "s.txt"))).toBe("Receipt No.\tPaid In");
  });
});
