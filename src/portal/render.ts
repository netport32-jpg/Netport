import { dateText, money, speedText, t, validityText, type Strings } from "./i18n";
import type { Lang, PortalConfig, PortalPackage, PortalState, PortalTheme } from "./types";

/**
 * Pure HTML renderer for the captive portal (and the admin theme preview). Every value from the
 * API or the URL goes through `esc`; ISP copy is plain text, never markup.
 */
export function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const FONTS: Record<PortalTheme["font"], string> = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
};
const RADII: Record<PortalTheme["radius"], string> = { square: "4px", rounded: "14px", pill: "999px" };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio of two hex colours (1–21); the backend refuses text below 4.5. */
export function contrast(a: string, b: string): number {
  if (!HEX.test(a) || !HEX.test(b)) return 1;
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever reads better on `bg` (same rule as the backend's onColor). */
export const onColor = (bg: string) => (luminance(bg) > 0.179 ? "#111111" : "#ffffff");

const safeUrl = (u: string | null) => (u && /^https:\/\/[^\s"'()<>\\]+$/.test(u) ? u : null);

/** CSS custom properties for a theme (inline style on the root). */
export function themeStyle(theme: PortalTheme): string {
  const c = theme.colors;
  const color = (v: string, fallback: string) => (HEX.test(v) ? v : fallback);
  const primary = color(c.primary, "#0f766e");
  const bg = safeUrl(theme.backgroundImageUrl);
  return [
    `--np-primary:${primary}`,
    `--np-on-primary:${onColor(primary)}`,
    `--np-bg:${color(c.background, "#ffffff")}`,
    `--np-surface:${color(c.surface, "#f5f5f5")}`,
    `--np-text:${color(c.text, "#111111")}`,
    `--np-muted:${color(c.muted, "#555555")}`,
    `--np-font:${FONTS[theme.font] ?? FONTS.system}`,
    `--np-radius:${RADII[theme.radius] ?? RADII.rounded}`,
    bg ? `--np-bg-image:url("${bg}")` : "",
  ]
    .filter(Boolean)
    .join(";");
}

function packageCard(s: Strings, lang: Lang, p: PortalPackage): string {
  const facts = [speedText(p), p.dataCapMb ? `${p.dataCapMb >= 1024 ? `${+(p.dataCapMb / 1024).toFixed(1)} GB` : `${p.dataCapMb} MB`}` : "", p.deviceLimit && p.deviceLimit > 1 ? s.devices(p.deviceLimit) : ""].filter(Boolean);
  const tag = p.isCurrent ? s.yourPackage : p.badge || (p.isPopular ? s.popular : "");
  return `<li><button type="button" class="np-pkg${p.isPopular ? " np-pkg--hot" : ""}" data-action="choose" data-id="${esc(p.id)}">
  ${tag ? `<span class="np-tag">${esc(tag)}</span>` : ""}
  <span class="np-pkg__name">${esc(p.name)}</span>
  <span class="np-pkg__price">${esc(money(p.price))}</span>
  <span class="np-pkg__validity">${esc(validityText(lang, p.validity))}</span>
  <span class="np-pkg__facts">${facts.map(esc).join(" · ")}</span>
  <span class="np-btn np-btn--sm" aria-hidden="true">${esc(s.buy)}</span>
</button></li>`;
}

function blocks(state: PortalState, cfg: PortalConfig): string {
  const s = t(state.lang);
  const theme = cfg.theme;
  const texts = theme.texts[state.lang];
  const out: string[] = [];
  for (const b of theme.blocks) {
    if (!b.enabled) continue;
    switch (b.id) {
      case "promo":
        if (texts.promo) out.push(`<section class="np-card np-promo">${esc(texts.promo)}</section>`);
        break;
      case "packages":
        out.push(
          cfg.packages.length
            ? `<section aria-label="${esc(s.packages)}"><ul class="np-pkgs np-pkgs--${theme.packagesLayout === "list" ? "list" : "grid"}">${cfg.packages.map((p) => packageCard(s, state.lang, p)).join("")}</ul></section>`
            : "",
        );
        break;
      case "access_code":
        out.push(`<section class="np-card np-center"><p>${esc(s.haveVoucher)}</p><button type="button" class="np-btn np-btn--ghost" data-action="voucher">${esc(s.useVoucher)}</button></section>`);
        break;
      case "voucher":
        out.push(`<section class="np-card"><label class="np-label" for="np-promo">${esc(s.promoLabel)}</label>
<input id="np-promo" class="np-input" data-bind="promo" autocomplete="off" autocapitalize="characters" maxlength="40" placeholder="${esc(s.promoPlaceholder)}" value="${esc(state.promo)}">
${state.promo ? `<p class="np-hint">${esc(s.promoApplied)}</p>` : ""}</section>`);
        break;
      case "already_paid":
        out.push(`<section class="np-card np-center"><p>${esc(s.alreadyPaid)}</p><button type="button" class="np-link" data-action="claim">${esc(s.alreadyPaidCta)}</button></section>`);
        break;
      case "support": {
        const { supportPhone, whatsappNumber } = cfg.isp;
        if (!supportPhone && !whatsappNumber) break;
        const wa = whatsappNumber?.replace(/\D/g, "");
        out.push(`<section class="np-card np-center"><p class="np-muted">${esc(texts.supportNote || s.support)}</p><div class="np-row">
${supportPhone ? `<a class="np-btn np-btn--ghost" href="tel:${esc(supportPhone.replace(/[^\d+]/g, ""))}">${esc(s.call)}</a>` : ""}
${wa ? `<a class="np-btn np-btn--ghost" href="https://wa.me/${esc(wa)}" rel="noopener">${esc(s.whatsapp)}</a>` : ""}</div></section>`);
        break;
      }
      case "terms": {
        const url = safeUrl(theme.termsUrl);
        if (url) out.push(`<p class="np-center np-small"><a href="${esc(url)}" rel="noopener" target="_blank">${esc(s.terms)}</a></p>`);
        break;
      }
    }
  }
  return out.join("\n");
}

/** "Have a voucher?" form; also offered offline (the router checks the code with RADIUS directly). */
function voucherForm(s: Strings, sc: { code: string; pin: string; error?: string; busy?: boolean }, offline: boolean): string {
  return `<form class="np-card np-stack" data-form="voucher" novalidate>
<button type="button" class="np-back" data-action="${offline ? "reload" : "home"}">← ${esc(s.back)}</button>
<h2>${esc(s.voucherTitle)}</h2>${offline ? `<p class="np-muted">${esc(s.voucherOffline)}</p>` : ""}
<label class="np-label" for="np-vcode">${esc(s.voucherCode)}</label>
<input id="np-vcode" name="code" class="np-input np-code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" placeholder="${esc(s.voucherCodeHint)}" value="${esc(sc.code)}" required aria-invalid="${sc.error ? "true" : "false"}"${sc.error ? ' aria-describedby="np-verr"' : ""}>
<label class="np-label" for="np-vpin">${esc(s.voucherPin)}</label>
<input id="np-vpin" name="pin" class="np-input" inputmode="numeric" autocomplete="off" pattern="[0-9]{4,8}" maxlength="8" value="${esc(sc.pin)}">
${sc.error ? `<p id="np-verr" class="np-error" role="alert">${esc(sc.error)}</p>` : ""}
<button class="np-btn np-btn--lg" type="submit"${sc.busy ? " disabled" : ""}>${esc(s.voucherSubmit)}</button></form>`;
}

function knownDevice(state: PortalState, cfg: PortalConfig): string {
  const d = cfg.device;
  if (!d) return "";
  const s = t(state.lang);
  if (d.status === "active") {
    return `<section class="np-card np-welcome"><h2>${esc(s.welcomeBack)}</h2>
<p class="np-muted">${esc(d.planName ?? "")}${d.expiresAt ? ` · ${esc(s.activeUntil(dateText(state.lang, d.expiresAt)))}` : ""}</p>
<button type="button" class="np-btn" data-action="connect">${esc(s.connect)}</button></section>`;
  }
  return `<section class="np-card np-muted">${esc(s.expired)}</section>`;
}

function screen(state: PortalState, cfg: PortalConfig): string {
  const s = t(state.lang);
  const sc = state.screen;
  switch (sc.name) {
    case "buy":
      return `<form class="np-card np-stack" data-form="pay" novalidate>
<button type="button" class="np-back" data-action="home">← ${esc(s.back)}</button>
<h2>${esc(sc.pkg.name)}</h2><p class="np-muted">${esc(validityText(state.lang, sc.pkg.validity))} · ${esc(speedText(sc.pkg))}</p>
${
  cfg.payments.stk
    ? `<label class="np-label" for="np-phone">${esc(s.phoneLabel)}</label>
<input id="np-phone" name="phone" class="np-input" inputmode="tel" autocomplete="tel" placeholder="${esc(s.phoneHint)}" value="${esc(sc.phone)}" required aria-invalid="${sc.error ? "true" : "false"}"${sc.error ? ' aria-describedby="np-err"' : ""}>
${sc.error ? `<p id="np-err" class="np-error" role="alert">${esc(sc.error)}</p>` : ""}
<label class="np-check"><input type="checkbox" name="offers" value="yes"> <span>${esc(s.offersOptIn)}</span></label>
<button class="np-btn np-btn--lg" type="submit"${sc.busy ? " disabled" : ""}>${esc(s.pay(money(sc.pkg.price)))}</button>`
    : `<p class="np-error">${esc(s.payNoStk)}</p>`
}</form>`;
    case "waiting":
      return `<section class="np-card np-center np-stack" aria-live="polite"><div class="np-spinner" aria-hidden="true"></div>
<h2>${esc(s.waitingTitle)}</h2><p>${esc(s.waitingBody(money(sc.pkg.price)))}</p>${sc.slow ? `<p class="np-muted">${esc(s.waitingSlow)}</p>` : ""}</section>`;
    case "failed":
      return `<section class="np-card np-center np-stack" role="alert"><h2>${esc(s.failedTitle)}</h2>
<p>${esc(sc.reason === "expired" ? s.expiredBody : s.failedBody)}</p>
<button type="button" class="np-btn" data-action="retry-pay">${esc(s.tryAgain)}</button>
<button type="button" class="np-link" data-action="home">${esc(s.back)}</button></section>`;
    case "claim":
      return `<form class="np-card np-stack" data-form="claim" novalidate>
<button type="button" class="np-back" data-action="home">← ${esc(s.back)}</button>
<h2>${esc(s.alreadyPaidCta)}</h2><label class="np-label" for="np-phone">${esc(s.phoneLabel)}</label>
<input id="np-phone" name="phone" class="np-input" inputmode="tel" autocomplete="tel" placeholder="${esc(s.phoneHint)}" value="${esc(sc.phone)}" required>
${sc.error ? `<p class="np-error" role="alert">${esc(sc.error)}</p>` : ""}
<button class="np-btn" type="submit"${sc.busy ? " disabled" : ""}>${esc(s.sendCode)}</button></form>`;
    case "claim_code":
      return `<form class="np-card np-stack" data-form="verify" novalidate>
<button type="button" class="np-back" data-action="claim">← ${esc(s.back)}</button>
<p>${esc(s.codeSent(sc.phone))}</p><label class="np-label" for="np-code">${esc(s.codeLabel)}</label>
<input id="np-code" name="code" class="np-input np-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
${sc.error ? `<p class="np-error" role="alert">${esc(sc.error)}</p>` : ""}
<button class="np-btn" type="submit"${sc.busy ? " disabled" : ""}>${esc(s.verify)}</button></form>`;
    case "devices":
      return `<section class="np-card np-stack"><h2>${esc(s.devicesTitle)}</h2><p class="np-muted">${esc(s.devicesBody)}</p>
<ul class="np-devices">${sc.devices
        .map(
          (d) =>
            `<li><span><strong>${esc(d.label || d.mac)}</strong><br><span class="np-small np-muted">${esc(d.label ? d.mac : "")} ${esc(s.lastSeen(d.lastSeenAt ? dateText(state.lang, d.lastSeenAt) : s.never))}</span></span>
<button type="button" class="np-btn np-btn--ghost np-btn--sm" data-action="remove-device" data-id="${esc(d.id)}"${sc.busy ? " disabled" : ""}>${esc(s.remove)}</button></li>`,
        )
        .join("")}</ul></section>`;
    case "voucher":
      return voucherForm(s, sc, !cfg);
    case "connecting":
      return `<section class="np-card np-center np-stack" aria-live="polite"><div class="np-spinner" aria-hidden="true"></div><h2>${esc(s.connecting)}</h2></section>`;
    case "paid_no_device":
      return `<section class="np-card np-center"><p>${esc(s.paidNoDevice)}</p></section>`;
    default:
      return `${knownDevice(state, cfg)}${blocks(state, cfg)}`;
  }
}

/** Full portal markup for a state (the root element included, so the theme travels with it). */
export function renderPortal(state: PortalState): string {
  const s = t(state.lang);
  const cfg = state.config;
  if (!cfg) {
    const sc = state.screen;
    // Offline: the API is out of reach but the router (and RADIUS on the hub) may not be.
    const body =
      sc.name === "voucher"
        ? voucherForm(s, sc, true)
        : sc.name === "offline" || sc.name === "error"
          ? `<p role="alert">${esc(sc.name === "offline" ? s.offline : sc.message)}</p><button type="button" class="np-btn" data-action="reload">${esc(s.retry)}</button>${
              sc.name === "offline" ? `<button type="button" class="np-link" data-action="voucher">${esc(s.useVoucher)}</button>` : ""
            }`
          : `<div class="np-spinner" aria-hidden="true"></div><p>${esc(s.loading)}</p>`;
    return `<div class="np-root"><main class="np-main np-center np-stack">${body}</main></div>`;
  }
  const theme = cfg.theme;
  const texts = theme.texts[state.lang];
  const logo = safeUrl(theme.logoUrl) ?? safeUrl(cfg.isp.logoUrl);
  const home = state.screen.name === "home";
  const flash = state.screen.name === "error" ? state.screen.message : state.routerError;
  return `<div class="np-root np-t-${esc(theme.template)}${theme.backgroundImageUrl ? " np-has-bg" : ""}" style="${esc(themeStyle(theme))}" lang="${state.lang}">
<header class="np-header">
  ${logo ? `<img class="np-logo" src="${esc(logo)}" alt="${esc(cfg.isp.name)}">` : `<span class="np-brand">${esc(cfg.isp.name)}</span>`}
  <button type="button" class="np-lang" data-action="lang">${esc(s.language)}</button>
</header>
<main class="np-main np-stack">
  ${home ? `<div class="np-hero"><h1>${esc(texts.headline)}</h1>${texts.subline ? `<p>${esc(texts.subline)}</p>` : ""}</div>` : ""}
  ${cfg.notice ? `<section class="np-card np-notice" role="status"><p><strong>${esc(s.outageTitle)}</strong></p><p>${esc(cfg.notice.message)}</p></section>` : ""}
  ${flash ? `<p class="np-card np-error" role="alert">${esc(flash)}</p>` : ""}
  ${screen(state, cfg)}
</main>
${theme.showPoweredBy ? `<footer class="np-footer">${esc(s.poweredBy)}</footer>` : ""}
</div>`;
}
