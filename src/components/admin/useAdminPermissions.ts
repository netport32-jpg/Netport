/**
 * Admin-side permission helpers. The shared `usePermissions` hook always reports
 * `isLoading: false`; until the session (and its permissions array) is present we
 * must deny privileged UI so actions don't flash for unauthorized staff.
 */
import { useAuth } from "@/stores/auth";
import { usePermissions } from "@/hooks/use-permissions";
import type { PermissionCode } from "@/lib/rbac";

export function useAdminPermissions() {
  const status = useAuth((s) => s.status);
  const session = useAuth((s) => s.session);
  const { can, canAny, isStaff, permissions } = usePermissions();

  const permissionsReady =
    status === "authenticated" &&
    isStaff &&
    Array.isArray(session?.permissions);

  const safeCan = (code: PermissionCode | PermissionCode[]) =>
    permissionsReady && can(code);

  const safeCanAny = (codes: PermissionCode[]) =>
    permissionsReady && canAny(codes);

  return {
    permissionsReady,
    permissions,
    can: safeCan,
    canAny: safeCanAny,
    isStaff,
    session,
  };
}
