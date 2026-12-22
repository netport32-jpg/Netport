import { Navigate } from "react-router-dom";
import { usePermissions } from "@/hooks/use-permissions";
import { ADMIN_NAV } from "@/components/admin/admin-nav";
import AdminTodayPage from "@/pages/admin/AdminTodayPage";

/**
 * /admin: the Overview for whoever may see it; anyone else lands on the first page their role
 * opens (a technician on Routers, an agent on Find a customer) instead of an empty screen.
 */
export default function AdminHome() {
  const { can, canAny } = usePermissions();
  if (can("overview.view")) return <AdminTodayPage />;
  const first = ADMIN_NAV.flatMap((s) => s.items ?? []).find(
    (l) => l.perm && (Array.isArray(l.perm) ? canAny(l.perm) : can(l.perm)),
  );
  return <Navigate to={first?.to ?? "/admin/security"} replace />;
}
