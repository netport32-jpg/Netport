/**
 * White-label branding utilities.
 *
 * The platform is multi-tenant (one core codebase, many ISPs).
 * Each tenant's branding lives in `AdminSettings` and is applied at runtime
 * via CSS variables — so the same React bundle reskins itself per tenant.
 *
 * In a "dedicated branded app" build (Android product flavor), the build
 * pipeline injects a default tenant slug at compile time via
 * `VITE_TENANT_SLUG` and an icon/package id is swapped at the native layer.
 */

/** Convert "#10B981" → "152 76% 38%" so Tailwind tokens (HSL) accept it. */
export function hexToHsl(hex: string): string | null {
  const m = hex.replace("#", "").match(/^([0-9a-f]{6})$/i);
  if (!m) return null;
  const int = parseInt(m[1], 16);
  const r = ((int >> 16) & 255) / 255;
  const g = ((int >> 8) & 255) / 255;
  const b = (int & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return `${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

export interface AppliedBranding {
  primaryColor?: string;
  appName?: string;
  logoUrl?: string;
}

/** Relative luminance (WCAG) of "#RRGGBB". */
function luminance(hex: string): number {
  const n = parseInt(hex.replace("#", ""), 16);
  const [r, g, b] = [n >> 16, n >> 8, n].map((v) => {
    const c = (v & 255) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const INK = "220 13% 9%";
const WHITE = "0 0% 100%";

/** The --tenant-* variables src/index.css reads, for both themes. Text on the colour is always readable. */
export function tenantVars(hex: string): Record<string, string> | null {
  const hsl = hexToHsl(hex);
  if (!hsl) return null;
  const [h, s, l] = hsl.replace(/%/g, "").split(" ").map(Number);
  const tone = (light: number, sat = s) => `${h} ${sat}% ${Math.round(Math.min(100, Math.max(0, light)))}%`;
  const onLight = 1.05 / (luminance(hex) + 0.05) >= 3 ? WHITE : INK;
  // On a near-black page a dark brand colour disappears: lift it.
  const dark = Math.max(l, 58);
  return {
    "--tenant-primary": hsl,
    "--tenant-on-primary": onLight,
    "--tenant-hover": tone(l > 20 ? l - 8 : l + 14),
    "--tenant-soft": tone(94, Math.min(s, 60)),
    "--tenant-primary-dark": tone(dark),
    "--tenant-on-primary-dark": dark === l && onLight === WHITE ? WHITE : INK,
    "--tenant-hover-dark": tone(dark + 8),
    "--tenant-soft-dark": tone(16, Math.min(s, 40)),
  };
}

const VARS = Object.keys(tenantVars("#000000")!);

/** Push branding into :root CSS vars + document title. Idempotent. */
export function applyBranding(b: AppliedBranding) {
  if (typeof document === "undefined") return;
  const vars = b.primaryColor ? tenantVars(b.primaryColor) : null;
  if (vars) for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
  if (b.appName) {
    document.title = b.appName;
  }
}

/** Back to NetPort's own colours (signed out of an ISP, or left a support session). */
export function clearBranding() {
  if (typeof document === "undefined") return;
  for (const k of VARS) document.documentElement.style.removeProperty(k);
}

/** Build-time tenant slug for dedicated branded app builds. */
export const TENANT_SLUG = (import.meta.env.VITE_TENANT_SLUG as string | undefined) ?? "default";
