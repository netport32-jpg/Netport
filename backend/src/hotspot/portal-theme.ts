/**
 * Captive-portal themes (MASTER_PLAN §30.1). A theme is a layout definition — blocks + tokens +
 * texts — never raw HTML/JS. Templates are complete starting points; a saved theme is a full,
 * validated object, so rendering never depends on template defaults changing later.
 */
import { z } from 'zod';

/** `voucher` = discount code on a purchase; `access_code` = "Have a Wi-Fi voucher?" (printed access codes). */
export const PORTAL_BLOCKS = ['promo', 'packages', 'access_code', 'voucher', 'already_paid', 'support', 'terms'] as const;
export type PortalBlock = (typeof PORTAL_BLOCKS)[number];
export const PORTAL_TEMPLATES = ['clean', 'bold', 'venue', 'estate', 'campus', 'event', 'dark', 'swahili_first'] as const;
export type PortalTemplate = (typeof PORTAL_TEMPLATES)[number];
export const PORTAL_FONTS = ['system', 'rounded', 'serif', 'mono'] as const;

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #0F766E');
/** Images load inside the walled garden, so only https and no credentials/fragments tricks. */
const imageUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((u) => {
    try {
      const url = new URL(u);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Use an https:// image address')
  .nullable();
const text = (max: number) => z.string().trim().max(max);

export const portalTextsSchema = z
  .object({
    headline: text(60),
    subline: text(140),
    promo: text(160),
    supportNote: text(120),
  })
  .strict();

/**
 * Themes saved before a block existed get it (enabled, placed after packages) so they keep
 * validating and rendering; applied on input and on read.
 */
export function withAllBlocks<T>(raw: T): T {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { blocks?: unknown }).blocks)) return raw;
  const blocks = [...(raw as unknown as { blocks: { id: string; enabled: boolean }[] }).blocks];
  for (const id of PORTAL_BLOCKS) {
    if (blocks.some((b) => b?.id === id)) continue;
    const after = blocks.findIndex((b) => b?.id === 'packages');
    blocks.splice(after >= 0 ? after + 1 : blocks.length, 0, { id, enabled: true });
  }
  return { ...raw, blocks };
}

const portalThemeObject = z
  .object({
    template: z.enum(PORTAL_TEMPLATES),
    colors: z.object({ primary: hex, background: hex, surface: hex, text: hex, muted: hex }).strict(),
    font: z.enum(PORTAL_FONTS),
    radius: z.enum(['square', 'rounded', 'pill']),
    packagesLayout: z.enum(['grid', 'list']),
    logoUrl: imageUrl,
    backgroundImageUrl: imageUrl,
    blocks: z
      .array(z.object({ id: z.enum(PORTAL_BLOCKS), enabled: z.boolean() }).strict())
      .length(PORTAL_BLOCKS.length)
      .refine((b) => new Set(b.map((x) => x.id)).size === b.length, 'Each block once')
      .refine((b) => b.some((x) => x.id === 'packages' && x.enabled), 'The packages block cannot be hidden'),
    texts: z.object({ en: portalTextsSchema, sw: portalTextsSchema }).strict(),
    defaultLanguage: z.enum(['en', 'sw']),
    termsUrl: z.string().trim().max(500).url().startsWith('https://').nullable(),
    showPoweredBy: z.boolean(),
  })
  .strict();

export const portalThemeSchema = z.preprocess(
  withAllBlocks,
  portalThemeObject.superRefine((t, ctx) => {
    // Body text must stay readable on cheap, dim screens in daylight (WCAG AA).
    if (contrast(t.colors.text, t.colors.background) < 4.5) ctx.addIssue({ code: 'custom', path: ['colors', 'text'], message: 'Text is hard to read on this background' });
    if (contrast(t.colors.text, t.colors.surface) < 4.5) ctx.addIssue({ code: 'custom', path: ['colors', 'surface'], message: 'Text is hard to read on cards of this colour' });
  }),
);
export type PortalTheme = z.infer<typeof portalThemeObject>;

// ---------------------------------------------------------------- colour maths (WCAG 2.x)

function luminance(hexColor: string): number {
  const n = parseInt(hexColor.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever reads better on `bg` (button labels on the primary colour). */
export const onColor = (bg: string) => (contrast('#FFFFFF', bg) >= contrast('#111111', bg) ? '#FFFFFF' : '#111111');

// ---------------------------------------------------------------- templates

const blocks = (order: PortalBlock[], off: PortalBlock[] = []) => order.map((id) => ({ id, enabled: !off.includes(id) }));
const EN = { headline: 'Get online in seconds', subline: 'Pick a package and pay with M-Pesa. You connect automatically.', promo: '', supportNote: 'Need help? Call or WhatsApp us.' };
const SW = { headline: 'Ingia mtandaoni kwa sekunde', subline: 'Chagua kifurushi na ulipe kwa M-Pesa. Utaunganishwa moja kwa moja.', promo: '', supportNote: 'Unahitaji msaada? Tupigie au tutumie WhatsApp.' };

export const TEMPLATES: Record<PortalTemplate, { label: string; description: string; theme: PortalTheme }> = {
  clean: {
    label: 'Clean',
    description: 'Light and calm. Works for any ISP.',
    theme: {
      template: 'clean',
      colors: { primary: '#0F766E', background: '#F8FAFC', surface: '#FFFFFF', text: '#0F172A', muted: '#64748B' },
      font: 'system',
      radius: 'rounded',
      packagesLayout: 'list',
      logoUrl: null,
      backgroundImageUrl: null,
      blocks: blocks(['promo', 'packages', 'access_code', 'already_paid', 'voucher', 'support', 'terms']),
      texts: { en: EN, sw: SW },
      defaultLanguage: 'en',
      termsUrl: null,
      showPoweredBy: true,
    },
  },
  bold: {
    label: 'Bold',
    description: 'Dark, high-contrast, big prices. Estates and street hotspots.',
    theme: {
      template: 'bold',
      colors: { primary: '#FACC15', background: '#0B1120', surface: '#1E293B', text: '#F8FAFC', muted: '#94A3B8' },
      font: 'rounded',
      radius: 'pill',
      packagesLayout: 'grid',
      logoUrl: null,
      backgroundImageUrl: null,
      blocks: blocks(['packages', 'access_code', 'promo', 'already_paid', 'voucher', 'support', 'terms']),
      texts: { en: { ...EN, headline: 'Fast Wi-Fi. Cheap bundles.' }, sw: { ...SW, headline: 'Wi-Fi ya kasi. Vifurushi nafuu.' } },
      defaultLanguage: 'en',
      termsUrl: null,
      showPoweredBy: true,
    },
  },
  venue: {
    label: 'Café / Venue',
    description: 'Warm, with a photo background and a promo first. Cafés, hotels, events.',
    theme: {
      template: 'venue',
      colors: { primary: '#B45309', background: '#FFFBEB', surface: '#FFFFFF', text: '#1C1917', muted: '#78716C' },
      font: 'serif',
      radius: 'rounded',
      packagesLayout: 'list',
      logoUrl: null,
      backgroundImageUrl: null,
      blocks: blocks(['promo', 'packages', 'access_code', 'voucher', 'already_paid', 'support', 'terms'], ['terms']),
      texts: {
        en: { ...EN, headline: 'Welcome! Enjoy our Wi-Fi', promo: 'Ask for today’s special at the counter.' },
        sw: { ...SW, headline: 'Karibu! Furahia Wi-Fi yetu', promo: 'Uliza ofa ya leo kaunta.' },
      },
      defaultLanguage: 'en',
      termsUrl: null,
      showPoweredBy: true,
    },
  },
  estate: {
    label: 'Estate',
    description: 'Homely and green. Apartment blocks and estate networks with monthly regulars.',
    theme: {
      template: 'estate',
      colors: { primary: '#15803D', background: '#F0FDF4', surface: '#FFFFFF', text: '#052E16', muted: '#4D7C0F' },
      font: 'rounded',
      radius: 'rounded',
      packagesLayout: 'list',
      logoUrl: null,
      backgroundImageUrl: null,
      blocks: blocks(['packages', 'already_paid', 'access_code', 'promo', 'support', 'voucher', 'terms'], ['voucher']),
      texts: {
        en: { ...EN, headline: 'Home Wi-Fi for the whole estate', subline: 'Daily, weekly and monthly packages. Pay with M-Pesa and stay connected.' },
        sw: { ...SW, headline: 'Wi-Fi ya nyumbani kwa mtaa mzima', subline: 'Vifurushi vya siku, wiki na mwezi. Lipa kwa M-Pesa ubaki mtandaoni.' },
      },
      defaultLanguage: 'en',
      termsUrl: null,
      showPoweredBy: true,
    },
  },
  campus: {
    label: 'Campus',
    description: 'Bright and quick. Hostels and colleges where students buy small bundles or vouchers.',
    theme: {
      template: 'campus',
      colors: { primary: '#4338CA', background: '#EEF2FF', surface: '#FFFFFF', text: '#1E1B4B', muted: '#4B5563' },
      font: 'system',
      radius: 'rounded',
      packagesLayout: 'grid',
      logoUrl: null,
      backgroundImageUrl: null,
      blocks: blocks(['access_code', 'packages', 'promo', 'already_paid', 'voucher', 'support', 'terms']),
      texts: {
        en: { ...EN, headline: 'Student Wi-Fi', subline: 'Hourly and daily bundles, or enter the voucher you bought from an agent.' },
        sw: { ...SW, headline: 'Wi-Fi ya wanafunzi', subline: 'Vifurushi vya saa na siku, au weka vocha uliyonunua kwa wakala.' },
      },
      defaultLanguage: 'en',
      termsUrl: null,
      showPoweredBy: true,
    },
  },
  event: {
    label: 'Event',
    description: 'Loud and festive, promo on top. Concerts, conferences, weddings with event vouchers.',
    theme: {
      template: 'event',
      colors: { primary: '#DB2777', background: '#FDF2F8', surface: '#FFFFFF', text: '#500724', muted: '#9D174D' },
      font: 'rounded',
      radius: 'pill',
      packagesLayout: 'grid',
      logoUrl: null,
      backgroundImageUrl: null,
      blocks: blocks(['promo', 'access_code', 'packages', 'support', 'already_paid', 'voucher', 'terms'], ['voucher', 'already_paid']),
      texts: {
        en: { ...EN, headline: 'Welcome to the event Wi-Fi', subline: 'Use the voucher on your ticket or buy a pass with M-Pesa.', promo: 'Share your moments with #ourevent' },
        sw: { ...SW, headline: 'Karibu kwenye Wi-Fi ya tukio', subline: 'Tumia vocha kwenye tiketi yako au nunua pasi kwa M-Pesa.', promo: 'Shiriki matukio yako na #tukioletu' },
      },
      defaultLanguage: 'en',
      termsUrl: null,
      showPoweredBy: true,
    },
  },
  dark: {
    label: 'Dark',
    description: 'Night mode with sharp corners. Easy on the eyes and on the battery (OLED phones).',
    theme: {
      template: 'dark',
      colors: { primary: '#22D3EE', background: '#09090B', surface: '#18181B', text: '#FAFAFA', muted: '#A1A1AA' },
      font: 'system',
      radius: 'square',
      packagesLayout: 'list',
      logoUrl: null,
      backgroundImageUrl: null,
      blocks: blocks(['packages', 'access_code', 'already_paid', 'promo', 'voucher', 'support', 'terms']),
      texts: { en: EN, sw: SW },
      defaultLanguage: 'en',
      termsUrl: null,
      showPoweredBy: true,
    },
  },
  swahili_first: {
    label: 'Swahili first',
    description: 'Kiswahili by default with plain wording. Rural and upcountry hotspots.',
    theme: {
      template: 'swahili_first',
      colors: { primary: '#B91C1C', background: '#FFFFFF', surface: '#F5F5F4', text: '#1C1917', muted: '#57534E' },
      font: 'rounded',
      radius: 'rounded',
      packagesLayout: 'list',
      logoUrl: null,
      backgroundImageUrl: null,
      blocks: blocks(['packages', 'access_code', 'already_paid', 'support', 'promo', 'voucher', 'terms']),
      texts: {
        en: { ...EN, headline: 'Internet for everyone', subline: 'Choose a package, pay with M-Pesa, and you are online.' },
        sw: { headline: 'Intaneti kwa kila mtu', subline: 'Chagua kifurushi, lipa kwa M-Pesa, na uko mtandaoni.', promo: '', supportNote: 'Shida yoyote? Tupigie simu au WhatsApp.' },
      },
      defaultLanguage: 'sw',
      termsUrl: null,
      showPoweredBy: true,
    },
  },
};

export const DEFAULT_PORTAL_THEME: PortalTheme = TEMPLATES.clean.theme;
