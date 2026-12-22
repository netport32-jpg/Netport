/**
 * Fonts an ISP can choose (mirror of backend/src/tenancy/brand-fonts.ts). Each is self-hosted:
 * the dynamic import pulls in only the chosen font's CSS and woff2 files, the first time it is used.
 */
export interface BrandFont {
  label: string;
  /** CSS font-family stack. */
  family: string;
  kind: "sans" | "serif";
  load?: () => Promise<unknown>;
}

const ARCHIVO = '"Archivo Variable", "Archivo Fallback", ui-sans-serif, system-ui, sans-serif';

export const BRAND_FONTS = {
  archivo: { label: "Archivo (NetPort default)", family: ARCHIVO, kind: "sans" },
  inter: { label: "Inter", family: '"Inter Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/inter/wght.css") },
  poppins: {
    label: "Poppins",
    family: "Poppins, ui-sans-serif, system-ui, sans-serif",
    kind: "sans",
    load: () => Promise.all([import("@fontsource/poppins/latin-400.css"), import("@fontsource/poppins/latin-600.css"), import("@fontsource/poppins/latin-700.css")]),
  },
  montserrat: { label: "Montserrat", family: '"Montserrat Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/montserrat/wght.css") },
  nunito: { label: "Nunito", family: '"Nunito Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/nunito/wght.css") },
  "dm-sans": { label: "DM Sans", family: '"DM Sans Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/dm-sans/wght.css") },
  manrope: { label: "Manrope", family: '"Manrope Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/manrope/wght.css") },
  "open-sans": { label: "Open Sans", family: '"Open Sans Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/open-sans/wght.css") },
  raleway: { label: "Raleway", family: '"Raleway Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/raleway/wght.css") },
  "work-sans": { label: "Work Sans", family: '"Work Sans Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/work-sans/wght.css") },
  lato: {
    label: "Lato",
    family: "Lato, ui-sans-serif, system-ui, sans-serif",
    kind: "sans",
    load: () => Promise.all([import("@fontsource/lato/latin-400.css"), import("@fontsource/lato/latin-700.css")]),
  },
  roboto: { label: "Roboto", family: '"Roboto Variable", ui-sans-serif, system-ui, sans-serif', kind: "sans", load: () => import("@fontsource-variable/roboto/wght.css") },
  "playfair-display": { label: "Playfair Display (serif, headings)", family: '"Playfair Display Variable", Georgia, serif', kind: "serif", load: () => import("@fontsource-variable/playfair-display/wght.css") },
  merriweather: { label: "Merriweather (serif)", family: '"Merriweather Variable", Georgia, serif', kind: "serif", load: () => import("@fontsource-variable/merriweather/wght.css") },
} satisfies Record<string, BrandFont>;

export type BrandFontId = keyof typeof BRAND_FONTS;

export const isBrandFont = (id: string | null | undefined): id is BrandFontId => !!id && Object.prototype.hasOwnProperty.call(BRAND_FONTS, id);

/** Loads the font files (once) and returns its CSS family, or null for NetPort's default. */
export async function loadBrandFont(id: string | null | undefined): Promise<string | null> {
  if (!isBrandFont(id) || id === "archivo") return null;
  const f: BrandFont = BRAND_FONTS[id];
  try {
    await f.load?.();
  } catch {
    return null; // offline or a stale chunk: keep the default face
  }
  return f.family;
}

/** Sets --font-body / --font-heading on :root (read by Tailwind's font-sans and the heading rule). */
export async function applyBrandFonts(fonts: { body?: string | null; heading?: string | null }) {
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  const [body, heading] = await Promise.all([loadBrandFont(fonts.body), loadBrandFont(fonts.heading)]);
  if (body) root.setProperty("--font-body", body);
  else root.removeProperty("--font-body");
  if (heading) root.setProperty("--font-heading", heading);
  else root.removeProperty("--font-heading");
}

export function clearBrandFonts() {
  if (typeof document === "undefined") return;
  document.documentElement.style.removeProperty("--font-body");
  document.documentElement.style.removeProperty("--font-heading");
}
