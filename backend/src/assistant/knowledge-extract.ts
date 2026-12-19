import axios from 'axios';
import { assertSafeUrl, guardedHttpAgent, guardedHttpsAgent, OutboundBlockedError } from '../common/outbound';

/** Biggest upload / page we read. Plenty for price lists, FAQs and terms. */
export const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
/** Text kept per source after extraction (≈ 50 pages). */
export const MAX_SOURCE_CHARS = 150_000;
const CHUNK_CHARS = 1_200;

export class KnowledgeError extends Error {}

/** Collapse whitespace, drop control characters, cap the length. */
export function cleanText(s: string): string {
  return (
    s
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t\u00A0]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, MAX_SOURCE_CHARS)
  );
}

/**
 * Split on paragraph boundaries into pieces of about CHUNK_CHARS, so a search hit carries
 * enough context to answer from. A very long paragraph is cut on sentence ends.
 */
export function chunkText(text: string, size = CHUNK_CHARS): string[] {
  const parts = text.split(/\n{2,}/).flatMap((p) => (p.length <= size ? [p] : p.match(new RegExp(`[^]{1,${size}}(?:[.!?](?=\\s)|$|\\s)`, 'g')) ?? [p]));
  const out: string[] = [];
  let cur = '';
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    if (cur && cur.length + p.length + 2 > size) {
      out.push(cur);
      cur = '';
    }
    cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) out.push(cur);
  return out;
}

/** Readable text from an HTML page: drop scripts, styles, navigation chrome and tags. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = (/<title[^>]*>([^<]{1,200})<\/title>/i.exec(html)?.[1] ?? '').trim();
  const body = html
    .replace(/<(script|style|noscript|svg|iframe|template|nav|footer|header|form)\b[^]*?<\/\1>/gi, ' ')
    .replace(/<!--[^]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' ');
  return { title: decodeEntities(title), text: cleanText(decodeEntities(body)) };
}

function decodeEntities(s: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', hellip: '…' };
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    }
    return named[e.toLowerCase()] ?? m;
  });
}

export type DocKind = 'pdf' | 'docx' | 'text' | 'html';

/** Decide by magic bytes first, file name second: never trust the browser's MIME type alone. */
export function sniffDocument(name: string, buf: Buffer): DocKind {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  const lower = name.toLowerCase();
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    if (lower.endsWith('.docx')) return 'docx';
    throw new KnowledgeError('Only Word (.docx) files are supported from Office. Save other files as PDF.');
  }
  if (/\.(html?)$/.test(lower)) return 'html';
  if (/\.(txt|md|markdown|csv)$/.test(lower)) {
    if (buf.includes(0)) throw new KnowledgeError('That file is not plain text');
    return 'text';
  }
  throw new KnowledgeError('Upload a PDF, Word (.docx), text, Markdown or CSV file');
}

interface UnpdfModule {
  getDocumentProxy(data: Uint8Array): Promise<unknown>;
  extractText(pdf: unknown, opts: { mergePages: true }): Promise<{ totalPages: number; text: string }>;
}

// unpdf ships as an ES module only; load it lazily from this CommonJS build. The body is a fixed
// string (no user input), so this is not an eval of untrusted code.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const importEsm = new Function('s', 'return import(s)') as (s: string) => Promise<unknown>;

export async function extractDocument(name: string, buf: Buffer): Promise<string> {
  if (buf.length > MAX_SOURCE_BYTES) throw new KnowledgeError('That file is over 5 MB');
  const kind = sniffDocument(name, buf);
  let text: string;
  try {
    if (kind === 'pdf') {
      const unpdf = (await importEsm('unpdf')) as UnpdfModule;
      const pdf = await unpdf.getDocumentProxy(new Uint8Array(buf));
      text = (await unpdf.extractText(pdf, { mergePages: true })).text;
    } else if (kind === 'docx') {
      const mammoth = await import('mammoth');
      text = (await mammoth.extractRawText({ buffer: buf })).value;
    } else if (kind === 'html') {
      text = htmlToText(buf.toString('utf8')).text;
    } else {
      text = buf.toString('utf8');
    }
  } catch (err) {
    if (err instanceof KnowledgeError) throw err;
    throw new KnowledgeError('We could not read that file. If it is a scanned PDF, paste the text instead.');
  }
  const clean = cleanText(text);
  if (clean.length < 20) throw new KnowledgeError('We found no text in that file. If it is a scanned PDF, paste the text instead.');
  return clean;
}

/**
 * Fetch a public web page for the knowledge base: https only, public addresses only
 * (checked again at connect time), at most three redirects, each one re-checked.
 */
export async function fetchPage(raw: string): Promise<{ url: string; title: string; text: string }> {
  let url = raw;
  for (let hop = 0; hop < 4; hop++) {
    let safe: URL;
    try {
      safe = assertSafeUrl(url);
    } catch (err) {
      throw new KnowledgeError(err instanceof OutboundBlockedError ? err.message : 'That web address is not valid');
    }
    let res;
    try {
      res = await axios.get<ArrayBuffer>(safe.toString(), {
        responseType: 'arraybuffer',
        timeout: 15_000,
        maxRedirects: 0,
        maxContentLength: MAX_SOURCE_BYTES,
        httpsAgent: guardedHttpsAgent,
        httpAgent: guardedHttpAgent,
        validateStatus: () => true,
        headers: { 'User-Agent': 'NetPortBot/1.0 (+assistant knowledge import)', Accept: 'text/html,text/plain;q=0.9,*/*;q=0.1' },
      });
    } catch (err) {
      throw new KnowledgeError(err instanceof OutboundBlockedError || (err as { cause?: unknown }).cause instanceof OutboundBlockedError ? 'That address points to a private network' : 'We could not reach that page');
    }
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      url = new URL(String(res.headers.location), safe).toString();
      continue;
    }
    if (res.status !== 200) throw new KnowledgeError(`That page answered ${res.status}`);
    const type = String(res.headers['content-type'] ?? '');
    const buf = Buffer.from(res.data);
    if (type.includes('application/pdf')) return { url: safe.toString(), title: safe.hostname, text: await extractDocument('page.pdf', buf) };
    if (!/text\/(html|plain)|application\/xhtml/.test(type)) throw new KnowledgeError('That page is not a web page or text');
    const page = type.includes('text/plain') ? { title: '', text: cleanText(buf.toString('utf8')) } : htmlToText(buf.toString('utf8'));
    if (page.text.length < 50) throw new KnowledgeError('We found almost no text on that page. Sites that only load with JavaScript cannot be read; paste the text instead.');
    return { url: safe.toString(), title: page.title || safe.hostname, text: page.text };
  }
  throw new KnowledgeError('That page redirects too many times');
}
