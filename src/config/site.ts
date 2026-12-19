/**
 * Public company details used on the marketing site and legal pages.
 * Confirm these with the business owner before launch.
 */
export const SITE = {
  name: "NetPort",
  legalEntity: "NetPort",
  country: "Kenya",
  salesEmail: "sales@netport.co.ke",
  supportEmail: "support@netport.co.ke",
  privacyEmail: "privacy@netport.co.ke",
  routes: {
    signup: "/signup",
    login: "/login",
    privacy: "/legal/privacy",
    terms: "/legal/terms",
  },
} as const;
