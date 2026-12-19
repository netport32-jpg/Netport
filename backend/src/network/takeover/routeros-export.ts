/**
 * Parser for RouterOS `/export terse` output: one item per line,
 * `/<path words> <command> [selector] key=value ...`. Pure; never evaluates anything.
 */

const COMMAND_LIST = ['add', 'set', 'remove', 'enable', 'disable', 'move', 'unset', 'reset', 'print'] as const;
export type ExportCommand = (typeof COMMAND_LIST)[number];
const COMMANDS: ReadonlySet<string> = new Set(COMMAND_LIST);
const isCommand = (t: string | undefined): t is ExportCommand => t !== undefined && COMMANDS.has(t);

export interface ExportItem {
  /** e.g. "/ppp secret" */
  path: string;
  command: ExportCommand;
  /** `[ find ... ]` or a bare item name after `set`. */
  selector: string | null;
  props: Record<string, string>;
  line: number;
}

export interface ParsedExport {
  items: ExportItem[];
  header: { version: string | null; model: string | null; serial: string | null };
}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', f: '\f', v: '\v', _: ' ', '"': '"', '\\': '\\', $: '$', '?': '?' };

/** Reads a RouterOS escape at line[i] (a backslash); returns the character and the next index. */
function unescapeAt(line: string, i: number): [string, number] {
  const n = line[i + 1];
  if (/[0-9A-Fa-f]/.test(n) && /[0-9A-Fa-f]/.test(line[i + 2] ?? '')) return [String.fromCharCode(parseInt(line.slice(i + 1, i + 3), 16)), i + 3];
  return [ESCAPES[n] ?? n, i + 2];
}

/** Splits one line into tokens, honouring quotes, RouterOS escapes (quoted or not) and [ … ] groups. */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let i = 0;
  let inToken = false;
  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ' || ch === '\t') {
      if (inToken) {
        out.push(cur);
        cur = '';
        inToken = false;
      }
      i++;
      continue;
    }
    inToken = true;
    if (ch === '"') {
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          const [c, next] = unescapeAt(line, i);
          cur += c;
          i = next;
        } else {
          cur += line[i++];
        }
      }
      i++; // closing quote
      continue;
    }
    if (ch === '[' && !cur) {
      let depth = 0;
      let quoted = false;
      const start = i;
      for (; i < line.length; i++) {
        if (line[i] === '"' && line[i - 1] !== '\\') quoted = !quoted;
        if (quoted) continue;
        if (line[i] === '[') depth++;
        if (line[i] === ']' && --depth === 0) break;
      }
      cur = line.slice(start, i + 1);
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < line.length) {
      const [c, next] = unescapeAt(line, i);
      cur += c;
      i = next;
      continue;
    }
    cur += ch;
    i++;
  }
  if (inToken) out.push(cur);
  return out;
}

export function parseExport(text: string): ParsedExport {
  const header = { version: null as string | null, model: null as string | null, serial: null as string | null };
  const items: ExportItem[] = [];
  // Non-terse exports wrap long lines with a trailing backslash: join them first.
  const lines = text.replace(/\r\n?/g, '\n').replace(/\\\n\s*/g, '').split('\n');
  let section = '';
  lines.forEach((raw, idx) => {
    const line = raw.trim();
    if (!line) return;
    if (line.startsWith('#')) {
      const v = /by RouterOS (\S+)/.exec(line);
      if (v) header.version = v[1];
      const m = /^#\s*model\s*=\s*(.+)$/.exec(line);
      if (m) header.model = m[1].trim();
      const s = /^#\s*serial number\s*=\s*(.+)$/.exec(line);
      if (s) header.serial = s[1].trim();
      return;
    }
    const tokens = tokenize(line);
    let t = 0;
    let path = section;
    if (tokens[0]?.startsWith('/')) {
      const words: string[] = [tokens[0]];
      t = 1;
      while (t < tokens.length && !COMMANDS.has(tokens[t]) && !tokens[t].includes('=')) words.push(tokens[t++]);
      path = words.join(' ');
      if (t >= tokens.length) {
        section = path; // a bare section header (non-terse export)
        return;
      }
    }
    const command = tokens[t++];
    if (!isCommand(command)) return;
    let selector: string | null = null;
    const props: Record<string, string> = {};
    for (; t < tokens.length; t++) {
      const tok = tokens[t];
      const eq = tok.indexOf('=');
      if (eq > 0 && !tok.startsWith('[')) props[tok.slice(0, eq)] = tok.slice(eq + 1);
      else if (selector === null) selector = tok;
    }
    items.push({ path, command, selector, props, line: idx + 1 });
  });
  return { items, header };
}

/** "10M/10M", "512k/2M 1M/4M …" → highest of the first rx/tx pair, in Mbps (rounded, min 1). */
export function rateLimitMbps(rateLimit: string | undefined): number | null {
  const first = rateLimit?.trim().split(/\s+/)[0];
  if (!first) return null;
  const parts = first.split('/').map((p) => {
    const m = /^(\d+(?:\.\d+)?)([kKmMgG]?)$/.exec(p);
    if (!m) return null;
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    return unit === 'g' ? n * 1000 : unit === 'm' ? n : unit === 'k' ? n / 1000 : n / 1_000_000;
  });
  const valid = parts.filter((p): p is number => p !== null);
  if (!valid.length) return null;
  return Math.max(1, Math.round(Math.max(...valid)));
}
