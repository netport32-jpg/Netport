/** Captive portal data shapes (mirror backend/src/hotspot: portal-theme.ts, portal.service.ts). */

export type Lang = "en" | "sw";
export type BlockId = "promo" | "packages" | "access_code" | "voucher" | "already_paid" | "support" | "terms";

export interface PortalTexts {
  headline: string;
  subline: string;
  promo: string;
  supportNote: string;
}

export interface PortalTheme {
  template: "clean" | "bold" | "venue" | "estate" | "campus" | "event" | "dark" | "swahili_first";
  colors: { primary: string; background: string; surface: string; text: string; muted: string };
  font: "system" | "rounded" | "serif" | "mono";
  radius: "square" | "rounded" | "pill";
  packagesLayout: "grid" | "list";
  logoUrl: string | null;
  backgroundImageUrl: string | null;
  blocks: { id: BlockId; enabled: boolean }[];
  texts: Record<Lang, PortalTexts>;
  defaultLanguage: Lang;
  termsUrl: string | null;
  showPoweredBy: boolean;
}

export interface PortalPackage {
  id: string;
  name: string;
  price: number;
  speedMbps: number;
  uploadMbps?: number | null;
  validity: { unit: "minutes" | "hours" | "days" | "months"; value: number };
  dataCapMb?: number | null;
  deviceLimit?: number;
  badge?: string | null;
  isPopular?: boolean;
  description?: string;
  isCurrent?: boolean;
}

export interface PortalConfig {
  isp: { name: string; logoUrl: string | null; supportPhone: string | null; whatsappNumber: string | null };
  theme: PortalTheme;
  packages: PortalPackage[];
  device: { status: "active" | "expired"; planName: string | null; expiresAt: string | null; phoneHint: string } | null;
  /** The router's login page name as the ISP set it up (it may be a public-looking one). */
  loginHost?: string | null;
  payments: { stk: boolean };
  /** A confirmed outage on this router (§8.2): plain words for visitors, never internals. */
  notice?: { ref: string; status: "confirmed" | "mitigating"; message: string; eta: string | null; startedAt: string } | null;
}

export interface DeviceLogin {
  username: string;
  password: string;
  chap: boolean;
}

export interface PortalDevice {
  id: string;
  mac: string;
  label: string | null;
  lastSeenAt: string | null;
}

export interface SessionView {
  status: "awaiting_payment" | "paid" | "verified" | "failed" | "expired";
  active: boolean;
  expiresAt: string | null;
  binding: "bound" | "already" | "moved" | "limit" | "no_mac" | null;
  devices?: PortalDevice[];
  login: DeviceLogin | null;
}

/** What the router passed in the URL (see backend router-login-page.ts). */
export interface RouterParams {
  nasId: string;
  mac: string | null;
  ip: string | null;
  loginUrl: string | null;
  /** A login address that is not local: used only once the API confirms it is this router's. */
  unconfirmedLoginUrl?: string | null;
  origUrl: string | null;
  error: string | null;
  chapId: string | null;
  chapChallenge: string | null;
}

export type Screen =
  | { name: "loading" }
  | { name: "offline" }
  | { name: "error"; message: string }
  | { name: "home" }
  | { name: "buy"; pkg: PortalPackage; phone: string; error?: string; busy?: boolean }
  | { name: "waiting"; pkg: PortalPackage; phone: string; slow?: boolean }
  | { name: "failed"; pkg: PortalPackage; phone: string; reason: "failed" | "expired" }
  | { name: "claim"; phone: string; error?: string; busy?: boolean }
  /** `resume`: the purchase to finish once the code proves the phone (credit, or a free package). */
  | { name: "claim_code"; phone: string; error?: string; busy?: boolean; resume?: { pkg: PortalPackage; offers: boolean } }
  | { name: "devices"; devices: PortalDevice[]; busy?: boolean }
  | { name: "voucher"; code: string; pin: string; error?: string; busy?: boolean }
  | { name: "connecting" }
  | { name: "paid_no_device" };

export interface PortalState {
  lang: Lang;
  config: PortalConfig | null;
  screen: Screen;
  /** Promo code typed in the voucher block (applies to the next purchase). */
  promo: string;
  routerError: string | null;
}
