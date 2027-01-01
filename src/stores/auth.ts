import { create } from "zustand";
import type { Role, Session } from "@/lib/types";

/**
 * In-memory session. Nothing is persisted to localStorage: on reload the app calls
 * `bootstrapSession()` (src/lib/api.ts), which exchanges the httpOnly refresh cookie
 * for a fresh access token.
 */
/** `unreachable`: the server could not be asked whether there is a session; the app keeps trying. */
export type SessionStatus = "unknown" | "loading" | "unreachable" | "authenticated" | "anonymous";

interface AuthState {
  session: Session | null;
  status: SessionStatus;
  /** Phone/email typed on the subscriber login screen, carried to the OTP screen. */
  pendingIdentifier: string | null;
  /** Why the server ended the last session by itself, for the sign-in page. */
  ended: "idle" | "max" | "suspended" | null;
  /** Signed out on this device, but the server could not be told yet. */
  signOutPending: boolean;
  setPendingIdentifier: (v: string | null) => void;
  setStatus: (s: SessionStatus) => void;
  login: (s: Session) => void;
  /** Forgets the session in this tab only. To sign someone out, use `logout()` from src/lib/api.ts. */
  clear: (ended?: "idle" | "max" | "suspended") => void;
}

export const useAuth = create<AuthState>()((set) => ({
  session: null,
  status: "unknown",
  pendingIdentifier: null,
  ended: null,
  signOutPending: false,
  setPendingIdentifier: (v) => set({ pendingIdentifier: v }),
  setStatus: (status) => set({ status }),
  login: (session) => set({ session, status: "authenticated", pendingIdentifier: null, ended: null }),
  clear: (ended) => set({ session: null, status: "anonymous", pendingIdentifier: null, ended: ended ?? null }),
}));

/** Who is signed in, for telling one person (or one support visit) from another. */
export const personOf = (s: Session | null): string | null => (s ? `${s.role}:${s.user.id}:${s.support?.grantId ?? ""}` : null);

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
