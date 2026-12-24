import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Menu, X } from "lucide-react";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { SITE } from "@/config/site";
import { NAV_LINKS } from "./nav";
import "./landing.css";

/** For ISP owners only: their staff and customers sign in on the ISP's own address. */
export function SiteHeader() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className="mk sticky top-0 z-40 border-b border-[#dde1e4] bg-white">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      <div className="mk-wrap flex h-[68px] items-center justify-between gap-6">
        <Link to="/" aria-label="NetPort home">
          {/* This header is white in dark mode too, so the name keeps the dark ink. */}
          <BrandLogo wordmarkClassName="text-inherit" />
        </Link>
        <nav aria-label="Main" className="hidden lg:block">
          <ul className="flex items-center gap-7 text-base font-medium">
            {NAV_LINKS.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="underline-offset-4 hover:underline">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex items-center gap-2">
          <Link to={SITE.routes.login} className="hidden px-3 py-2 font-semibold underline-offset-4 hover:underline sm:block">
            Log in
          </Link>
          <Link to={SITE.routes.signup} className="mk-btn mk-btn-sm mk-btn-go">
            Start free
          </Link>
          <button
            type="button"
            className="grid h-11 w-11 place-items-center lg:hidden"
            aria-expanded={open}
            aria-controls="mk-mobile-nav"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X /> : <Menu />}
          </button>
        </div>
      </div>
      <nav id="mk-mobile-nav" aria-label="Mobile" hidden={!open} className="border-t border-[#dde1e4] lg:hidden">
        <ul className="mk-wrap grid py-2">
          {NAV_LINKS.map((l) => (
            <li key={l.href}>
              <a href={l.href} onClick={() => setOpen(false)} className="block py-3 text-lg font-semibold">
                {l.label}
              </a>
            </li>
          ))}
          <li className="py-3">
            <Link to={SITE.routes.login} className="mk-btn mk-btn-line w-full">
              Log in
            </Link>
          </li>
        </ul>
      </nav>
    </header>
  );
}
