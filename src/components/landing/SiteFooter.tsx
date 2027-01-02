import { Link } from "react-router-dom";
import { BrandMark } from "@/components/shared/BrandLogo";
import { SITE, companyLine, legalLinks } from "@/config/site";
import { NAV_LINKS } from "./nav";
import "./landing.css";

const MORE_LINKS = [
  { to: "/mpesa-billing", label: "M-Pesa billing" },
  { to: "/mikrotik-billing", label: "MikroTik billing" },
  { to: "/hotspot-billing", label: "Hotspot billing" },
  { to: SITE.routes.security, label: "Security" },
  { to: "/about", label: "About NetPort" },
];

export function SiteFooter() {
  return (
    <footer className="mk mk-dark">
      <div className="mk-wrap grid gap-10 py-14 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr_1fr]">
        <div>
          <span className="inline-flex items-center gap-2.5 text-lg font-bold">
            <BrandMark inverted /> NetPort
          </span>
          <p className="mk-muted mt-4 max-w-xs text-[15px] leading-relaxed">
            Billing, M-Pesa, MikroTik, hotspot and customer support for internet providers in Kenya.
          </p>
        </div>
        <nav aria-label="Product">
          <p className="font-bold">Product</p>
          <ul className="mk-muted mt-4 grid gap-2.5 text-[15px]">
            {NAV_LINKS.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="hover:text-white">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label="What NetPort does">
          <p className="font-bold">What it does</p>
          <ul className="mk-muted mt-4 grid gap-2.5 text-[15px]">
            {MORE_LINKS.map((l) => (
              <li key={l.to}>
                <Link to={l.to} className="hover:text-white">
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label="Account">
          <p className="font-bold">Your account</p>
          <ul className="mk-muted mt-4 grid gap-2.5 text-[15px]">
            <li>
              <Link to={SITE.routes.signup} className="hover:text-white">
                Start free
              </Link>
            </li>
            <li>
              <Link to={SITE.routes.login} className="hover:text-white">
                Log in
              </Link>
            </li>
            <li>
              <a href="/status/netport" className="hover:text-white">
                Service status
              </a>
            </li>
            <li>
              <a href={`mailto:${SITE.salesEmail}`} className="hover:text-white">
                {SITE.salesEmail}
              </a>
            </li>
          </ul>
        </nav>
        <nav aria-label="Legal">
          <p className="font-bold">Legal</p>
          <ul className="mk-muted mt-4 grid gap-2.5 text-[15px]">
            {legalLinks().map((l) => (
              <li key={l.to}>
                <Link to={l.to} className="hover:text-white">
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <div className="border-t border-white/20">
        <div className="mk-wrap mk-muted flex flex-col gap-2 py-6 text-sm sm:flex-row sm:justify-between">
          <p>© {new Date().getFullYear()} {companyLine() ?? SITE.legalEntity}. Made in Kenya for Kenyan ISPs.</p>
          <p>Prices in Kenyan shillings, before VAT.</p>
        </div>
      </div>
    </footer>
  );
}
