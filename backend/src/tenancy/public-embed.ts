/** What an ISP's own website needs to show the "get our app" banner or button. Public branding only. */
export interface EmbedConfig {
  slug: string;
  appName: string;
  primaryColor: string;
  logoUrl: string;
  landingHeadline: string;
  landingCtaLabel: string;
  installUrl: string;
}

/** Black or white, whichever reads better on the ISP's colour. */
export function inkOn(hex: string): '#111418' | '#ffffff' {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#ffffff';
  const lin = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return 1.05 / (l + 0.05) >= 3 ? '#ffffff' : '#111418';
}

/** Runs in the visitor's browser on the ISP's site. Plain ES5, no eval, no innerHTML, no requests. */
function client(cfg: EmbedConfig & { ink: string }) {
  const w = window as unknown as Record<string, unknown>;
  const me =
    (document.currentScript as HTMLScriptElement | null) ||
    (document.querySelector('script[src*="/public/embed/' + cfg.slug + '.js"]'));
  const opt = function (name: string) {
    return (me && me.getAttribute('data-' + name)) || '';
  };
  if (w.__netportEmbed) return;
  w.__netportEmbed = cfg.slug;

  const sw = (opt('lang') || document.documentElement.lang || '').toLowerCase().indexOf('sw') === 0;
  const label = opt('label') || (sw ? 'Pakua programu' : 'Get the app');
  const line = cfg.landingHeadline || (sw ? 'Lipa, ongeza muda na upate msaada.' : 'Pay, renew and get help from your phone.');
  const KEY = 'np_app_banner_closed';

  function style(n: HTMLElement, css: Record<string, string>) {
    for (const k in css) (n.style as unknown as Record<string, string>)[k] = css[k];
    return n;
  }
  function link(text: string, css: Record<string, string>) {
    const a = document.createElement('a');
    a.href = cfg.installUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = text;
    style(a, { display: 'inline-block', fontFamily: 'inherit', fontWeight: '700', fontSize: '15px', lineHeight: '20px', padding: '12px 18px', borderRadius: '8px', textDecoration: 'none' });
    return style(a, css);
  }

  /** Fills every <div data-netport-install></div>, also ones a framework adds later. */
  function buttons() {
    const spots = document.querySelectorAll('[data-netport-install]');
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      if (s.querySelector('[data-np]')) continue;
      const a = link(s.getAttribute('data-label') || label, { background: cfg.primaryColor, color: cfg.ink });
      a.setAttribute('data-np', '');
      s.appendChild(a);
    }
    return spots.length;
  }

  function banner() {
    try {
      if (Date.now() - Number(localStorage.getItem(KEY) || 0) < 14 * 864e5) return;
    } catch {
      /* private mode: show it */
    }
    const box = style(document.createElement('div'), {
      position: 'fixed', zIndex: '2147483000', left: '12px', right: '12px', bottom: '12px', maxWidth: '440px', margin: '0 auto', boxSizing: 'border-box',
      display: 'flex', alignItems: 'center', gap: '12px', padding: '12px', background: '#ffffff', color: '#111418', textAlign: 'left',
      border: '1px solid rgba(0,0,0,.14)', borderRadius: '12px', boxShadow: '0 10px 30px rgba(0,0,0,.18)', fontFamily: 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
    });
    box.id = 'netport-embed-banner';
    box.setAttribute('role', 'complementary');
    box.setAttribute('aria-label', cfg.appName);
    if (cfg.logoUrl) {
      const img = document.createElement('img');
      img.src = cfg.logoUrl;
      img.alt = '';
      box.appendChild(style(img, { width: '40px', height: '40px', objectFit: 'contain', flex: 'none' }));
    }
    const copy = style(document.createElement('div'), { flex: '1', minWidth: '0' });
    const name = style(document.createElement('div'), { fontWeight: '700', fontSize: '15px', lineHeight: '20px' });
    name.textContent = cfg.appName;
    const sub = style(document.createElement('div'), { fontSize: '13px', lineHeight: '18px', color: '#4a5058' });
    sub.textContent = line;
    copy.appendChild(name);
    copy.appendChild(sub);
    box.appendChild(copy);
    box.appendChild(link(label, { background: cfg.primaryColor, color: cfg.ink, flex: 'none', padding: '10px 14px', fontSize: '14px' }));
    const x = document.createElement('button');
    x.type = 'button';
    x.setAttribute('aria-label', sw ? 'Funga' : 'Close');
    x.textContent = '×';
    style(x, { flex: 'none', width: '32px', height: '32px', padding: '0', border: '0', background: 'transparent', color: '#4a5058', fontSize: '22px', lineHeight: '32px', cursor: 'pointer' });
    x.onclick = function () {
      box.parentNode?.removeChild(box);
      try {
        localStorage.setItem(KEY, String(Date.now()));
      } catch {
        /* private mode */
      }
    };
    box.appendChild(x);
    document.body.appendChild(box);
  }

  function start() {
    const found = buttons();
    if (window.MutationObserver) new MutationObserver(buttons).observe(document.body, { childList: true, subtree: true });
    if (opt('mode') !== 'button' && !found) banner();
  }
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
}

/**
 * The script served at GET /public/embed/{slug}.js. Branding is written into it, so it makes no
 * request of its own: ISP websites are on origins the API's CORS list doesn't know.
 * Served with a 5-minute cache, so a new logo or colour shows up without touching the website.
 */
export function buildEmbedScript(cfg: EmbedConfig): string {
  const data = JSON.stringify({ ...cfg, ink: inkOn(cfg.primaryColor) }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `/* NetPort: install-app banner and button */\n(${client.toString()})(${data});\n`;
}
