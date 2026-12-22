/**
 * Turns a plain-text product email into simple, client-safe HTML.
 *
 * - A link alone on its line becomes a button. The first one is labelled `buttonLabel`
 *   (e.g. "Verify email"); any later ones "Open link". Pass a list to label each button in order.
 * - Every button repeats its address underneath as text, for clients that strip buttons.
 * - Links inside a sentence stay ordinary links. Everything else is escaped.
 *
 * The plain-text part is still sent alongside, so nothing depends on HTML rendering.
 */

const URL_RE = /https?:\/\/[^\s<>"']+/g;
const LONE_URL_RE = /^https?:\/\/[^\s<>"']+$/;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function linkify(line: string): string {
  let out = '';
  let last = 0;
  for (const m of line.matchAll(URL_RE)) {
    const url = m[0];
    out += esc(line.slice(last, m.index)) + `<a href="${esc(url)}" style="color:#2563eb;">${esc(url)}</a>`;
    last = (m.index ?? 0) + url.length;
  }
  return out + esc(line.slice(last));
}

function button(url: string, label: string): string {
  const href = esc(url);
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 8px;"><tr>` +
    `<td style="border-radius:8px;background:#2563eb;">` +
    `<a href="${href}" target="_blank" style="display:inline-block;padding:12px 24px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px;">${esc(label)}</a>` +
    `</td></tr></table>` +
    `<p style="margin:0 0 16px;font-size:12px;color:#6b7280;line-height:1.5;">If the button doesn't work, copy this link into your browser:<br>` +
    `<a href="${href}" style="color:#6b7280;word-break:break-all;">${href}</a></p>`
  );
}

export function renderEmailHtml(text: string, buttonLabel: string | readonly string[] = 'Open link'): string {
  const labels = typeof buttonLabel === 'string' ? [buttonLabel] : buttonLabel;
  let buttons = 0;
  const blocks = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((para) => {
      const lines = para.split('\n');
      const parts: string[] = [];
      let prose: string[] = [];
      const flush = () => {
        if (prose.length) parts.push(`<p style="margin:0 0 16px;line-height:1.6;">${prose.map(linkify).join('<br>')}</p>`);
        prose = [];
      };
      for (const line of lines) {
        const trimmed = line.trim();
        if (LONE_URL_RE.test(trimmed)) {
          flush();
          parts.push(button(trimmed, labels[buttons++] ?? 'Open link'));
        } else {
          prose.push(line);
        }
      }
      flush();
      return parts.join('');
    })
    .join('');

  return (
    `<!doctype html><html><body style="margin:0;padding:0;background:#f3f4f6;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6;padding:24px 12px;"><tr><td align="center">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:12px;">` +
    `<tr><td style="padding:28px 32px 12px;font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#111827;">${blocks}</td></tr>` +
    `</table></td></tr></table></body></html>`
  );
}
