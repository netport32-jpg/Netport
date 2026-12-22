/**
 * Fonts an ISP can pick for its portal and app. The SPA self-hosts each one (src/lib/brand-fonts.ts)
 * and loads only the chosen files, so no third-party font host and no CSP change.
 */
export const BRAND_FONT_IDS = [
  'archivo',
  'inter',
  'poppins',
  'montserrat',
  'nunito',
  'dm-sans',
  'manrope',
  'open-sans',
  'raleway',
  'work-sans',
  'lato',
  'roboto',
  'playfair-display',
  'merriweather',
] as const;
export type BrandFontId = (typeof BRAND_FONT_IDS)[number];
