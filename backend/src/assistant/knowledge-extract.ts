import { Worker } from 'node:worker_threads';
import { inflateRawSync } from 'node:zlib';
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
  const parts = text.split(/\n{2,}/).flatMap((p) => cutLong(p, size));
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

/** Pieces of at most `size`, cut after a sentence, else at a space, else anywhere. Loses nothing. */
function cutLong(text: string, size: number): string[] {
  const out: string[] = [];
  let at = 0;
  while (text.length - at > size) {
    const window = text.slice(at, at + size);
    const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '));
    const space = window.lastIndexOf(' ');
    const cut = sentence > size / 2 ? sentence + 1 : space > 0 ? space : size;
    out.push(text.slice(at, at + cut));
    at += cut;
  }
  out.push(text.slice(at));
  return out;
}

/** Elements whose content is never part of the page's text. */
const DROP = new Set(['script', 'style', 'noscript', 'svg', 'iframe', 'template', 'nav', 'footer', 'header', 'form']);
const LINE_BREAK = new Set(['br', '/p', '/div', '/li', '/h1', '/h2', '/h3', '/h4', '/h5', '/h6', '/tr', '/section', '/article']);

/**
 * Readable text from an HTML page: drop scripts, styles, navigation chrome and tags. One pass from
 * left to right, never going back: pages come from strangers, and a pattern that re-scans the rest
 * of the document at every `<` can be made to run for hours.
 */
export function htmlToText(html: string): { title: string; text: string } {
  const lower = html.toLowerCase();
  // Where each closing tag next appears; a tag that is never closed is looked for only once.
  const missing = new Set<string>();
  const find = (needle: string, from: number): number => {
    if (missing.has(needle)) return -1;
    const at = lower.indexOf(needle, from);
    if (at < 0) missing.add(needle);
    return at;
  };
  const out: string[] = [];
  let title = '';
  let i = 0;
  while (i < html.length) {
    const open = find('<', i);
    if (open < 0) {
      out.push(html.slice(i));
      break;
    }
    out.push(html.slice(i, open), ' ');
    if (lower.startsWith('<!--', open)) {
      const end = find('-->', open + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const close = find('>', open + 1);
    if (close < 0) break;
    const name = /^\/?[a-z][a-z0-9]{0,15}/.exec(lower.slice(open + 1, open + 18))?.[0] ?? '';
    i = close + 1;
    if (DROP.has(name)) {
      const end = find(`</${name}`, i);
      if (end >= 0) i = Math.max(i, (find('>', end) + 1) || html.length);
    } else if (name === 'title') {
      const end = find('</title', i);
      if (end >= 0 && !title) title = html.slice(i, Math.min(end, i + 200)).trim();
      if (end >= 0) i = end;
    } else if (LINE_BREAK.has(name)) out.push('\n');
    else if (name === 'li') out.push('\n• ');
  }
  return { title: decodeEntities(title), text: cleanText(decodeEntities(out.join(''))) };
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

/** What a document may unpack to. A 5 MB upload can hold gigabytes of repeated bytes. */
const MAX_UNPACKED_BYTES = 40 * 1024 * 1024;
const EXTRACT_TIMEOUT_MS = 20_000;

/** Unpacks every part of a zip against one budget before a library that has none opens it. */
export function assertZipIsSmall(buf: Buffer): void {
  const tooLarge = () => new KnowledgeError('That document is too large once opened');
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0 || eocd + 22 > buf.length) throw new KnowledgeError('That Word file is damaged');
  let at = buf.readUInt32LE(eocd + 16);
  let left = MAX_UNPACKED_BYTES;
  for (let n = 0; at + 46 <= buf.length && buf.readUInt32LE(at) === 0x02014b50; n++) {
    if (n > 2_000) throw tooLarge();
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const local = buf.readUInt32LE(at + 42);
    if (local + 30 > buf.length) throw new KnowledgeError('That Word file is damaged');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (method === 8) {
      try {
        left -= inflateRawSync(buf.subarray(start, start + size), { maxOutputLength: Math.max(1, left) }).length;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
        throw new KnowledgeError('That Word file is damaged');
      }
    } else left -= size;
    if (left <= 0) throw tooLarge();
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
}

/**
 * PDF and Word parsers run in their own thread with a memory cap and a deadline: whatever a file
 * does to them, the server keeps answering. Plain JavaScript, so it runs the same from `dist` and
 * from the tests. `unpdf` is an ES module, hence the dynamic import.
 */
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
(async () => {
  const bytes = workerData.bytes;
  if (workerData.kind === 'pdf') {
    const unpdf = await import(pathToFileURL(workerData.module).href);
    const pdf = await unpdf.getDocumentProxy(new Uint8Array(bytes));
    if (pdf.numPages > 500) throw new Error('pages');
    return (await unpdf.extractText(pdf, { mergePages: true })).text;
  }
  return (await require(workerData.module).extractRawText({ buffer: Buffer.from(bytes) })).value;
})().then((text) => parentPort.postMessage({ text: text.slice(0, 2000000) }), () => parentPort.postMessage({ failed: true }));
`;

function parseInWorker(kind: 'pdf' | 'docx', buf: Buffer): Promise<string> {
  const worker = new Worker(WORKER, {
    eval: true,
    workerData: { kind, bytes: new Uint8Array(buf), module: require.resolve(kind === 'pdf' ? 'unpdf' : 'mammoth') },
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    env: {}, // the parser has no business with our secrets
  });
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new KnowledgeError('That document takes too long to read. Paste the text instead.')), EXTRACT_TIMEOUT_MS);
    worker.once('message', (m: { text?: string }) => {
      clearTimeout(timer);
      if (m.text === undefined) reject(new Error('unreadable'));
      else resolve(m.text);
    });
    worker.once('error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  }).finally(() => void worker.terminate());
}

export async function extractDocument(name: string, buf: Buffer): Promise<string> {
  if (buf.length > MAX_SOURCE_BYTES) throw new KnowledgeError('That file is over 5 MB');
  const kind = sniffDocument(name, buf);
  let text: string;
  try {
    if (kind === 'pdf') {
      text = await parseInWorker('pdf', buf);
    } else if (kind === 'docx') {
      assertZipIsSmall(buf);
      text = await parseInWorker('docx', buf);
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
