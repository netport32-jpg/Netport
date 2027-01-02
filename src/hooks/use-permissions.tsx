/**
 * Permission hook + gate component.
 *
 * Permissions come from the session (`Session.permissions`, computed server-side from the
 * staff member's roles). Deny by default: no session, not staff, or a missing code → false.
 * The server enforces the same rules (AND semantics); this only drives what the UI shows.
 */
import { useMemo } from "react";
import { useAuth } from "@/stores/auth";
import { SETTINGS_PARTS, type PermissionCode } from "@/lib/rbac";

/** During a release the website can be newer than the server, which then still sends the one old settings permission. */
function withNewNames(codes: readonly string[]): PermissionCode[] {
  return (codes.includes("settings.manage") ? [...codes, ...SETTINGS_PARTS, "requests.manage"] : codes) as PermissionCode[];
}

export function usePermissions() {
  const session = useAuth((s) => s.session);
  const isStaff = session?.role === "staff";

  const permissions = useMemo<Set<PermissionCode>>(
    () => new Set(isStaff ? withNewNames(session!.permissions) : []),
    [isStaff, session],
  );

  /** True only if every listed permission is held. */
  const can = (code: PermissionCode | PermissionCode[]) => {
    if (!isStaff) return false;
    const codes = Array.isArray(code) ? code : [code];
    return codes.every((c) => permissions.has(c));
  };

  const canAny = (codes: PermissionCode[]) => isStaff && codes.some((c) => permissions.has(c));

  return { permissions, can, canAny, isStaff, isLoading: false };
}

interface GateProps {
  permission?: PermissionCode | PermissionCode[];
  anyOf?: PermissionCode[];
  fallback?: React.ReactNode;
  children: React.ReactNode;
}

export function PermissionGate({ permission, anyOf, fallback = null, children }: GateProps) {
  const { can, canAny } = usePermissions();
  const ok = permission ? can(permission) : anyOf ? canAny(anyOf) : false;
  return ok ? <>{children}</> : <>{fallback}</>;
}
