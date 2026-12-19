/**
 * Minimal PDF 1.4 writer for receipts and statements: text (Helvetica / Helvetica-Bold,
 * WinAnsi), lines and filled rectangles on A4 pages. No images, no external fonts, no
 * dependencies — the documents are small and their layout is fixed.
 */

export const A4 = { width: 595.28, height: 841.89 } as const;

type Rgb = readonly [number, number, number];

export interface TextOpts {
  size?: number;
  bold?: boolean;
  color?: Rgb;
  /** Right-align at x instead of starting at x. */
  align?: 'left' | 'right';
}

/** Hex colour (#RRGGBB) to PDF RGB in 0..1; falls back to near-black. */
export function rgb(hex: string | null | undefined): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return [0.1, 0.1, 0.1];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Helvetica advance widths (1/1000 em) for printable ASCII; others use an average. */
const HELV =
  '278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584'
    .split(',')
    .map(Number);

export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    w += c >= 32 && c <= 126 ? HELV[c - 32] : 556;
  }
  return (w / 1000) * size * (bold ? 1.06 : 1);
}

/** WinAnsi-safe literal string: escapes delimiters, maps common Unicode, drops the rest. */
function pdfString(s: string): string {
  const mapped = s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/\u00a0/g, ' ');
  let out = '';
  for (const ch of mapped) {
    const c = ch.charCodeAt(0);
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (c >= 32 && c <= 126) out += ch;
    else if (c >= 160 && c <= 255) out += `\\${c.toString(8).padStart(3, '0')}`;
    else out += '?';
  }
  return `(${out})`;
}

const n = (v: number) => (Math.round(v * 100) / 100).toString();

export class PdfDocument {
  private readonly pages: string[][] = [];
  private ops: string[] = [];

  constructor(private readonly info: { title: string; author?: string }) {
    this.addPage();
  }

  addPage(): void {
    this.ops = [];
    this.pages.push(this.ops);
  }

  get pageCount(): number {
    return this.pages.length;
  }

  /** y is measured from the top of the page, like a screen. */
  text(x: number, y: number, s: string, o: TextOpts = {}): void {
    const size = o.size ?? 10;
    const [r, g, b] = o.color ?? [0.1, 0.1, 0.1];
    const left = o.align === 'right' ? x - textWidth(s, size, o.bold) : x;
    this.ops.push(`BT ${n(r)} ${n(g)} ${n(b)} rg /${o.bold ? 'F2' : 'F1'} ${n(size)} Tf ${n(left)} ${n(A4.height - y)} Td ${pdfString(s)} Tj ET`);
  }

  line(x1: number, y1: number, x2: number, y2: number, color: Rgb = [0.85, 0.85, 0.85], width = 0.6): void {
    this.ops.push(`${n(color[0])} ${n(color[1])} ${n(color[2])} RG ${n(width)} w ${n(x1)} ${n(A4.height - y1)} m ${n(x2)} ${n(A4.height - y2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number, color: Rgb): void {
    this.ops.push(`${n(color[0])} ${n(color[1])} ${n(color[2])} rg ${n(x)} ${n(A4.height - y - h)} ${n(w)} ${n(h)} re f`);
  }

  /** Truncates to fit `maxWidth`, adding an ellipsis. */
  fit(s: string, maxWidth: number, size: number, bold = false): string {
    if (textWidth(s, size, bold) <= maxWidth) return s;
    let t = s;
    while (t.length > 1 && textWidth(`${t}...`, size, bold) > maxWidth) t = t.slice(0, -1);
    return `${t}...`;
  }

  toBuffer(): Buffer {
    const objects: string[] = [];
    const add = (body: string) => objects.push(body) - 1 + 1; // 1-based object number
    const catalog = add('');
    const pagesObj = add('');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids: number[] = [];
    for (const ops of this.pages) {
      const stream = ops.join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      kids.push(
        add(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`,
        ),
      );
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const infoObj = add(`<< /Title ${pdfString(this.info.title)} /Producer (NetPort)${this.info.author ? ` /Author ${pdfString(this.info.author)}` : ''} >>`);

    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${o.toString().padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
