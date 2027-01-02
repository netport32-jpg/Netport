/**
 * Public company details used on the marketing site and legal pages.
 * Confirm these with the business owner before launch.
 */
export const SITE = {
  name: "NetPort",
  legalEntity: "NetPort",
  /** From the registration certificate. Shown on the site and legal pages only once filled in. */
  registeredName: null as string | null,
  companyNumber: null as string | null,
  registeredAddress: null as string | null,
  /** Certificate number from the Data Protection Commissioner. We say we are registered only when we hold it. */
  odpcCertificate: null as string | null,
  country: "Kenya",
  salesEmail: "sales@netport.co.ke",
  supportEmail: "support@netport.co.ke",
  privacyEmail: "privacy@netport.co.ke",
  routes: {
    signup: "/signup",
    login: "/login",
    privacy: "/legal/privacy",
    terms: "/legal/terms",
    security: "/legal/security",
    refunds: "/legal/refunds",
    processing: "/legal/data-processing",
  },
  /**
   * The day each new document starts to apply, for example "1 March 2027". Null = a draft: only the
   * NetPort team can read it, and nothing links to it. Before setting a date: the lawyer has approved
   * the text, and ISPs were told in time (Policies & records → Tell ISPs).
   */
  inForce: {
    refunds: null as string | null,
    processing: null as string | null,
  },
};

/** "Example Ltd, company no. PVT-123, P.O. Box 1, Nairobi", or null while the details are missing. */
export function companyLine(s: Pick<typeof SITE, "registeredName" | "companyNumber" | "registeredAddress"> = SITE): string | null {
  if (!s.registeredName) return null;
  return [s.registeredName, s.companyNumber && `company no. ${s.companyNumber}`, s.registeredAddress].filter(Boolean).join(", ");
}

/** Every legal page people may read now. */
export const legalLinks = (): { to: string; label: string }[] => [
  { to: SITE.routes.privacy, label: "Privacy" },
  { to: SITE.routes.terms, label: "Terms" },
  { to: SITE.routes.security, label: "Security" },
  ...(SITE.inForce.refunds ? [{ to: SITE.routes.refunds, label: "Refunds" }] : []),
  ...(SITE.inForce.processing ? [{ to: SITE.routes.processing, label: "Data processing agreement" }] : []),
];
