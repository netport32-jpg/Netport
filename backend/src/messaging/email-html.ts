import { inkOn } from '../tenancy/public-embed';

/**
 * Turns a plain-text email into simple HTML that Gmail and phone mail apps show well.
 *
 * - One button: the first link alone on its line, or, when there is none, the first line that ends
 *   in a link ("Open the job: https://..."). Its address is repeated underneath as text.
 * - Other links stay ordinary links. Everything else is escaped.
 * - Only links to our own pages (`trusted`) become links: a name or a note typed by a stranger can
 *   hold an address, and must not turn into a button in mail that carries the ISP's name.
 *
 * The plain-text part is always sent alongside, and nothing here needs images or reports back.
 */

export interface EmailBrand {
  name: string;
  /** #rrggbb */
  color: string;
  /** Public https address of the logo, or null. */
  logoUrl: string | null;
  /** NetPort's own mail, not an ISP's. */
  netport: boolean;
  supportEmail: string | null;
  supportPhone: string | null;
}

export const NETPORT_COLOR = '#1747C9';
export const netportBrand = (supportEmail: string | null): EmailBrand => ({ name: 'NetPort', color: NETPORT_COLOR, logoUrl: null, netport: true, supportEmail, supportPhone: null });

const URL_RE = /https?:\/\/[^\s<>"']+/g;
const LONE_URL_RE = /^https?:\/\/[^\s<>"']+$/;
/** "Open the job: https://..." */
const LABELLED_URL_RE = /^([^:\n]{2,40}): (https?:\/\/[^\s<>"']+)$/;
const FONT = 'font-family:Arial,Helvetica,sans-serif;';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

type Trusted = (host: string) => boolean;

function isOurs(url: string, trusted: Trusted): boolean {
  try {
    const u = new URL(url);
    // "https://our-page.example@other.example" goes to the second address.
    return !u.username && !u.password && trusted(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function linkify(line: string, color: string, trusted: Trusted): string {
  let out = '';
  let last = 0;
  for (const m of line.matchAll(URL_RE)) {
    const url = m[0];
    out += esc(line.slice(last, m.index)) + (isOurs(url, trusted) ? `<a href="${esc(url)}" style="color:${color};">${esc(url)}</a>` : esc(url));
    last = (m.index ?? 0) + url.length;
  }
  return out + esc(line.slice(last));
}

function button(url: string, label: string, color: string): string {
  const href = esc(url);
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 8px;"><tr>` +
    `<td bgcolor="${color}" style="border-radius:8px;background:${color};">` +
    `<a href="${href}" target="_blank" style="display:inline-block;padding:14px 28px;${FONT}font-size:16px;font-weight:bold;color:${inkOn(color)};text-decoration:none;border-radius:8px;">${esc(label)}</a>` +
    `</td></tr></table>` +
    `<p style="margin:0 0 16px;font-size:13px;color:#6b7280;line-height:1.5;">If the button doesn't work, copy this link into your browser:<br>` +
    `<a href="${href}" style="color:#6b7280;word-break:break-all;">${href}</a></p>`
  );
}

function plainLink(url: string, label: string, color: string): string {
  return `<p style="margin:0 0 16px;line-height:1.5;"><a href="${esc(url)}" style="color:${color};">${esc(label)}</a><br><span style="font-size:13px;color:#6b7280;word-break:break-all;">${esc(url)}</span></p>`;
}

function header(b: EmailBrand): string {
  // The name is always written out, so the mail is clear with images off.
  const logo = b.logoUrl ? `<td style="padding-right:12px;"><img src="${esc(b.logoUrl)}" alt="" height="36" style="display:block;height:36px;width:auto;max-width:140px;border:0;"></td>` : '';
  return (
    `<tr><td style="padding:20px 28px;border-bottom:3px solid ${b.color};"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${logo}` +
    `<td style="${FONT}font-size:18px;font-weight:bold;color:#111827;">${esc(b.name)}</td></tr></table></td></tr>`
  );
}

/** The closing lines, the same in both parts of the mail. */
function footerLines(b: EmailBrand): string[] {
  const contact = [b.supportPhone, b.supportEmail].filter(Boolean).join(' or ');
  return [`Sent by ${b.name}.`, ...(contact ? [`Need help? Contact ${contact}.`] : [])];
}

export function renderEmailText(text: string, brand: EmailBrand): string {
  return `${text.trimEnd()}\n\n${footerLines(brand).join('\n')}\n`;
}

export function renderEmailHtml(
  text: string,
  buttonLabel: string | readonly string[] = 'Open link',
  opts: { brand?: EmailBrand; trusted?: Trusted } = {},
): string {
  const labels = typeof buttonLabel === 'string' ? [buttonLabel] : buttonLabel;
  const trusted = opts.trusted ?? (() => true);
  const color = /^#[0-9a-f]{6}$/i.test(opts.brand?.color ?? '') ? opts.brand!.color : NETPORT_COLOR;
  const brand = opts.brand && { ...opts.brand, color };
  // A yellow button is fine with dark words on it; yellow words on white are not.
  const linkColor = inkOn(color) === '#ffffff' ? color : '#111827';
  const body = text.replace(/\r\n/g, '\n').trim();
  const lone = (line: string) => LONE_URL_RE.test(line.trim()) && isOurs(line.trim(), trusted);
  const hasLone = body.split('\n').some(lone);
  let links = 0;

  const blocks = body
    .split(/\n{2,}/)
    .map((para) => {
      const parts: string[] = [];
      let prose: string[] = [];
      const flush = () => {
        if (prose.length) parts.push(`<p style="margin:0 0 16px;line-height:1.6;">${prose.map((l) => linkify(l, linkColor, trusted)).join('<br>')}</p>`);
        prose = [];
      };
      for (const line of para.split('\n')) {
        const named = !hasLone && links === 0 ? LABELLED_URL_RE.exec(line.trim()) : null;
        if (lone(line)) {
          flush();
          const label = labels[links] ?? 'Open link';
          parts.push(links === 0 ? button(line.trim(), label, color) : plainLink(line.trim(), label, linkColor));
          links++;
        } else if (named && isOurs(named[2], trusted)) {
          flush();
          parts.push(button(named[2], named[1], color));
          links++;
        } else {
          prose.push(line);
        }
      }
      flush();
      return parts.join('');
    })
    .join('');

  const footer = brand
    ? `<tr><td style="padding:16px 28px 24px;border-top:1px solid #e5e7eb;${FONT}font-size:13px;line-height:1.6;color:#6b7280;">${footerLines(brand).map(esc).join('<br>')}</td></tr>`
    : '';
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"></head>` +
    `<body style="margin:0;padding:0;background:#f3f4f6;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6;"><tr><td align="center" style="padding:24px 12px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:12px;">` +
    (brand ? header(brand) : '') +
    `<tr><td style="padding:24px 28px 8px;${FONT}font-size:16px;color:#111827;word-break:break-word;">${blocks}</td></tr>${footer}` +
    `</table></td></tr></table></body></html>`
  );
}
