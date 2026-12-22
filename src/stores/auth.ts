import { create } from "zustand";
import type { Role, Session } from "@/lib/types";

/**
 * In-memory session. Nothing is persisted to localStorage: on reload the app calls
 * `bootstrapSession()` (src/lib/api.ts), which exchanges the httpOnly refresh cookie
 * for a fresh access token.
 */
export type SessionStatus = "unknown" | "loading" | "authenticated" | "anonymous";

interface AuthState {
  session: Session | null;
  status: SessionStatus;
  /** Phone/email typed on the subscriber login screen, carried to the OTP screen. */
  pendingIdentifier: string | null;
  setPendingIdentifier: (v: string | null) => void;
  setStatus: (s: SessionStatus) => void;
  login: (s: Session) => void;
  /** Clears local state only. Use `logout()` from src/lib/api.ts to also revoke the refresh cookie. */
  clear: () => void;
  /** @deprecated alias of `clear`; prefer `logout()` from src/lib/api.ts. */
  logout: () => void;
}

export const useAuth = create<AuthState>()((set) => ({
  session: null,
  status: "unknown",
  pendingIdentifier: null,
  setPendingIdentifier: (v) => set({ pendingIdentifier: v }),
  setStatus: (status) => set({ status }),
  login: (session) => set({ session, status: "authenticated", pendingIdentifier: null }),
  clear: () => set({ session: null, status: "anonymous" }),
  logout: () => set({ session: null, status: "anonymous", pendingIdentifier: null }),
}));

/** Where each principal lands after sign-in. */
export function homePathFor(role: Role | undefined | null): string {
  switch (role) {
    case "platform_owner":
      return "/platform";
    case "staff":
      return "/admin";
    case "subscriber":
      return "/app";
    case "reseller":
      return "/reseller";
    default:
      return "/auth/login";
  }
}

/**
 * Where a signed-in person lands (MASTER_PLAN §7.2): their own choice, else their role's home,
 * else Today. Only console paths are honoured, so a stored value can't send anyone off-site.
 */
export function landingFor(session: Session): string {
  if (session.role !== "staff") return homePathFor(session.role);
  const pick = session.security?.homeRoute;
  if (pick && /^\/admin(\/[a-z-]+)?$/.test(pick)) return pick === "/admin/money" ? "/admin/finance" : pick;
  const roles = new Set(session.staffRoles.map((r) => r.slug));
  const can = (p: string) => session.permissions.includes(p);
  if (roles.has("super_admin")) return "/admin";
  if (roles.has("customer_service") && (can("customers.search") || can("customers.view"))) return "/admin/queue";
  if (roles.has("accounting") && can("payments.view")) return "/admin/finance";
  if (roles.has("tech_support") && can("network.view")) return "/admin/network";
  if (roles.has("marketing") && can("campaigns.view")) return "/admin/campaigns";
  return "/admin";
}

/** Login screen for each principal (used when a guard bounces an anonymous visitor). */
export function loginPathFor(role: Role): string {
  if (role === "reseller") return "/reseller/login";
  return role === "platform_owner" ? "/auth/platform" : role === "staff" ? "/auth/staff" : "/auth/login";
}
