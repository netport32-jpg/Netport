import { Navigate } from "react-router-dom";
import { ShieldAlert } from "lucide-react";
import { usePermissions } from "@/hooks/use-permissions";
import type { PermissionCode } from "@/lib/rbac";

interface Props {
  permission: PermissionCode | PermissionCode[];
  /** Pass the list as "any of" instead of "all of" (e.g. outages: network team or support agents). */
  any?: boolean;
  children: React.ReactNode;
}

/**
 * Route-level guard inside AdminRoute (staff only). Requires every listed permission (or one, with `any`);
 * otherwise shows a friendly "no access" state instead of a hard 404.
 */
export function PermissionRoute({ permission, any, children }: Props) {
  const { can, canAny, isStaff } = usePermissions();

  if (!isStaff) return <Navigate to="/" replace />;

  const allowed = any && Array.isArray(permission) ? canAny(permission) : can(permission);
  if (!allowed) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-2xl border border-border/60 bg-card p-10 text-center">
        <span className="grid h-12 w-12 place-items-center rounded-full bg-warning/10 text-warning">
          <ShieldAlert className="h-6 w-6" />
        </span>
        <h2 className="font-display text-lg font-bold">No access</h2>
        <p className="text-sm text-muted-foreground">
          You don't have permission to view this page. Ask a Super Admin to grant you the
          <span className="mx-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
            {Array.isArray(permission) ? permission.join(any ? " or " : ", ") : permission}
          </span>
          permission.
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
