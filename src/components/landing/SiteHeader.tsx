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
    <header className="mk sticky top-0 z-40 border-b-2 border-[#14171a] bg-white">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      <div className="mk-wrap flex h-[68px] items-center justify-between gap-6">
        <Link to="/" aria-label="NetPort home">
          <BrandLogo />
        </Link>
        <nav aria-label="Main" className="hidden lg:block">
          <ul className="flex items-center gap-7 text-[15px] font-semibold">
            {NAV_LINKS.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="hover:underline hover:decoration-[#ffd500] hover:decoration-2 hover:underline-offset-4">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex items-center gap-2">
          <Link to={SITE.routes.login} className="mk-btn mk-btn-line hidden !min-h-[42px] sm:inline-flex">
            Log in
          </Link>
          <Link to={SITE.routes.signup} className="mk-btn mk-btn-ink !min-h-[42px]">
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
      <nav id="mk-mobile-nav" aria-label="Mobile" hidden={!open} className="border-t-2 border-[#14171a] lg:hidden">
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
