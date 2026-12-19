import { NavLink } from "react-router-dom";
import { Home, CreditCard, LifeBuoy, User } from "lucide-react";
import { cn } from "@/lib/utils";

/** Max 4 items — Home · Pay · Support · Account (design system §6). */
const items = [
  { to: "/app", label: "Home", icon: Home, end: true },
  { to: "/app/subscription", label: "Pay", icon: CreditCard },
  { to: "/app/support", label: "Support", icon: LifeBuoy },
  { to: "/app/profile", label: "Account", icon: User },
];

export function BottomNav() {
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 backdrop-blur-sm safe-bottom md:hidden"
      aria-label="Primary"
    >
      <ul className="grid grid-cols-4">
        {items.map(({ to, label, icon: Icon, end }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  "flex min-h-[52px] flex-col items-center justify-center gap-0.5 py-2 text-xs font-medium transition-colors duration-fast",
                  isActive ? "text-primary" : "text-muted-foreground",
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={cn(
                      "grid h-9 w-9 place-items-center rounded-lg transition-colors duration-fast",
                      isActive && "bg-primary-soft",
                    )}
                  >
                    <Icon className="h-5 w-5" strokeWidth={isActive ? 2.4 : 2} aria-hidden />
                  </span>
                  {label}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
