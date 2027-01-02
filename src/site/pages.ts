import { SITE } from "@/config/site";

/** The one address search engines should show. ISPs' own addresses never use this file. */
export const SITE_URL = "https://netport.co.ke";

export interface SitePageInfo {
  /** Without a slash at the end, except the home page. */
  path: string;
  /** Shown as the blue line in search results. Different on every page, 65 characters at most. */
  title: string;
  /** Shown under it. What the reader gets, 70 to 165 characters. */
  description: string;
  /** The day the words last really changed (YYYY-MM-DD). Goes in the sitemap: never change it to look fresh. */
  updated: string;
  /** Short name for the trail above the title. */
  crumb?: string;
}

/** Every public page of netport.co.ke. Each one is written out as a full page when the site is built. */
export const SITE_PAGES: SitePageInfo[] = [
  {
    path: "/",
    title: "NetPort: ISP billing software for Kenya, with M-Pesa & MikroTik",
    description:
      "NetPort matches every M-Pesa payment, switches the customer back on at your MikroTik and sends the SMS. Billing for PPPoE and hotspot ISPs in Kenya. 14 days free.",
    updated: "2027-01-02",
  },
  {
    path: "/pricing",
    title: "NetPort pricing: pay per active customer | ISP billing in Kenya",
    description: "What NetPort costs an internet provider in Kenya, with worked examples for PPPoE and hotspot. One bill a month for what you used. 14 days free, no card.",
    updated: "2027-01-02",
    crumb: "Pricing",
  },
  {
    path: "/mpesa-billing",
    title: "M-Pesa billing for ISPs: payments that reconnect customers | NetPort",
    description: "How NetPort matches Paybill and Till payments to internet customers, reconnects them, and deals with wrong account numbers. The money goes to your own account.",
    updated: "2027-01-02",
    crumb: "M-Pesa billing",
  },
  {
    path: "/mikrotik-billing",
    title: "MikroTik billing software for PPPoE and hotspot | NetPort Kenya",
    description: "Connect a MikroTik to NetPort with one pasted line. Packages, speeds, expiry and reconnection for PPPoE and hotspot customers, without opening Winbox each time.",
    updated: "2027-01-02",
    crumb: "MikroTik billing",
  },
  {
    path: "/hotspot-billing",
    title: "Hotspot billing system with M-Pesa and vouchers | NetPort Kenya",
    description: "Sell Wi-Fi by the hour, day or week on your MikroTik: your own login page, M-Pesa prompts, vouchers through shops, and a count of what each agent sold.",
    updated: "2027-01-02",
    crumb: "Hotspot billing",
  },
  {
    path: "/guides",
    title: "Guides for Kenyan ISPs: M-Pesa, MikroTik, moving systems | NetPort",
    description: "Step-by-step guides from NetPort's own manual: connect a Paybill or Till, set up a MikroTik, and move customers from a spreadsheet or another billing system.",
    updated: "2027-01-02",
    crumb: "Guides",
  },
  {
    path: "/guides/mpesa-paybill",
    title: "Connect an M-Pesa Paybill or Till to ISP billing | NetPort guide",
    description: "What you need from Safaricom, how to add your Daraja keys to NetPort, how payments find the right customer, and what to do when one does not arrive.",
    updated: "2027-01-01",
    crumb: "M-Pesa: Paybill or Till",
  },
  {
    path: "/guides/mikrotik-setup",
    title: "Set up a MikroTik for PPPoE and hotspot billing | NetPort guide",
    description: "Connect a RouterOS 7 MikroTik to NetPort step by step, keep the router safe, and fix the three problems people meet most often during setup.",
    updated: "2026-12-31",
    crumb: "Connecting a MikroTik",
  },
  {
    path: "/guides/moving-from-another-system",
    title: "Move ISP customers from another billing system | NetPort guide",
    description: "Bring customers, balances and past payments into NetPort from Excel or CSV, one area at a time, without cutting anyone off. Includes common import problems.",
    updated: "2026-12-23",
    crumb: "Moving from another system",
  },
  {
    path: "/about",
    title: "About NetPort: who we are and how to reach us | Kenya",
    description: "NetPort is billing and network software made in Kenya for internet service providers. What it does, what it does not do, and how to reach a person.",
    updated: "2027-01-02",
    crumb: "About",
  },
  {
    path: SITE.routes.privacy,
    title: "Privacy policy | NetPort",
    description: "What personal data NetPort keeps about internet providers and their customers, why, for how long, who else handles it, and how to ask for a copy or removal.",
    updated: "2026-12-31",
    crumb: "Privacy policy",
  },
  {
    path: SITE.routes.terms,
    title: "Terms of service | NetPort",
    description: "The agreement between NetPort and the internet providers that use it: fees and the free trial, responsibilities, data, cancelling and limits on liability.",
    updated: "2026-12-24",
    crumb: "Terms of service",
  },
  {
    path: SITE.routes.security,
    title: "Security: how NetPort protects ISPs' data | NetPort",
    description: "How NetPort keeps one ISP's records apart from another's, protects M-Pesa keys and router passwords, signs people in, and how to report a weakness.",
    updated: "2027-01-02",
    crumb: "Security",
  },
];

/** The guides shown to everyone. The rest stay inside the console. */
export const PUBLIC_GUIDES = ["mpesa-paybill", "mikrotik-setup", "moving-from-another-system"];

export const pageInfo = (path: string) => SITE_PAGES.find((p) => p.path === (path.replace(/\/+$/, "") || "/"));

export const pageUrl = (path: string) => `${SITE_URL}${path}`;

/** What search engines are told about NetPort itself. Only facts the page also shows; no made-up ratings. */
export function structuredData(page: SitePageInfo): object {
  const graph: object[] = [];
  if (page.path === "/") {
    graph.push(
      {
        "@type": "Organization",
        "@id": `${SITE_URL}/#organization`,
        name: SITE.name,
        ...(SITE.registeredName ? { legalName: SITE.registeredName } : {}),
        url: `${SITE_URL}/`,
        logo: `${SITE_URL}/app-icon-512.png`,
        description: "Billing and network software for internet service providers in Kenya.",
        email: SITE.salesEmail,
        areaServed: { "@type": "Country", name: "Kenya" },
        contactPoint: [
          { "@type": "ContactPoint", contactType: "sales", email: SITE.salesEmail, areaServed: "KE", availableLanguage: ["en", "sw"] },
          { "@type": "ContactPoint", contactType: "customer support", email: SITE.supportEmail, areaServed: "KE", availableLanguage: ["en", "sw"] },
        ],
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        name: SITE.name,
        alternateName: ["NetPort Kenya", "netport.co.ke"],
        url: `${SITE_URL}/`,
        inLanguage: "en-KE",
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
      {
        "@type": "SoftwareApplication",
        name: SITE.name,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        url: `${SITE_URL}/`,
        description: page.description,
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
    );
  } else {
    const parent = page.path.startsWith("/guides/") ? pageInfo("/guides") : undefined;
    const trail = [{ name: "Home", path: "/" }, ...(parent ? [{ name: parent.crumb, path: parent.path }] : []), { name: page.crumb, path: page.path }];
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: trail.map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, item: pageUrl(t.path) })),
    });
  }
  return { "@context": "https://schema.org", "@graph": graph };
}
