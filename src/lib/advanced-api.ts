/**
 * Staff, roles, audit log and vouchers. Thin typed wrappers over `api.*`.
 * Role/staff writes may fail with PRIVILEGE_ESCALATION (granting permissions you don't hold)
 * or OWNER_PROTECTED (changing the workspace owner).
 */
import { api } from "./api";
import type {
  AuditLog,
  PermissionCatalogueEntry,
  StaffInviteInput,
  StaffRole,
  StaffUser,
  Voucher,
  VoucherCreateInput,
  VoucherKpis,
  VoucherRedemption,
  VoucherRedemptionStatus,
} from "./advanced-types";
import type { UUID } from "./types";

export interface AuditQuery {
  page?: number;
  limit?: number;
  actorId?: UUID;
  /** Prefix match, e.g. "payment." */
  action?: string;
  targetType?: string;
  /** ISO 8601 window: from inclusive, to exclusive. */
  from?: string;
  to?: string;
}

export const advancedApi = {
  // ---------- Roles ----------
  /** What this ISP can give: a part NetPort has not opened yet is not in it. */
  permissionCodes: async () => (await api.list<{ code: string }>("/permissions")).map((p) => p.code),
  listRoles: () => api.list<StaffRole>("/roles"),
  listPermissions: () => api.list<PermissionCatalogueEntry>("/permissions"),
  cloneRole: (sourceRoleId: UUID, name: string, description?: string) =>
    api.post<StaffRole>("/roles/clone", { sourceRoleId, name, ...(description ? { description } : {}) }),
  updateRolePermissions: (roleId: UUID, permissions: string[]) => api.put<StaffRole>(`/roles/${roleId}/permissions`, { permissions }),
  deleteRole: (roleId: UUID) => api.del(`/roles/${roleId}`),

  // ---------- Staff ----------
  listStaff: () => api.list<StaffUser>("/staff"),
  inviteStaff: (input: StaffInviteInput) => api.post<StaffUser>("/staff/invite", input),
  resendInvite: (id: UUID) => api.post<{ success: true }>(`/staff/${id}/resend-invite`),
  grantStaffAccess: (id: UUID, input: { email: string; roleIds: UUID[] }) => api.post<StaffUser>(`/staff/${id}/grant-access`, input),
  updateStaff: (id: UUID, patch: Partial<Omit<StaffInviteInput, "email">>) => api.patch<StaffUser>(`/staff/${id}`, patch),
  setStaffStatus: (id: UUID, status: "active" | "suspended") => api.post<StaffUser>(`/staff/${id}/status`, { status }),

  // ---------- Audit ----------
  pageAudit: (q: AuditQuery = {}) => api.page<AuditLog>("/audit", { ...q }),

  // ---------- Vouchers ----------
  listVouchers: (q: { search?: string; isActive?: boolean } = {}) =>
    api.list<Voucher>("/vouchers", { search: q.search, isActive: q.isActive === undefined ? undefined : String(q.isActive) }),
  voucherKpis: () => api.get<VoucherKpis>("/vouchers/kpis"),
  listRedemptions: (q: { voucherId?: UUID; customerId?: UUID; status?: VoucherRedemptionStatus } = {}) =>
    api.list<VoucherRedemption>("/vouchers/redemptions", { ...q }),
  createVoucher: (input: VoucherCreateInput) => api.post<Voucher>("/vouchers", input),
  updateVoucher: (id: UUID, patch: Partial<VoucherCreateInput>) => api.patch<Voucher>(`/vouchers/${id}`, patch),
  toggleVoucher: (id: UUID) => api.post<Voucher>(`/vouchers/${id}/toggle`),
  deleteVoucher: (id: UUID) => api.del(`/vouchers/${id}`),
};
