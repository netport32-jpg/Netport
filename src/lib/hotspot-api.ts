/**
 * Hotspot (MASTER_PLAN §5, §30.1): captive-portal themes and the devices bound to an account.
 * Theme shapes are shared with the portal bundle (src/portal/types.ts).
 */
import { api } from "./api";
import type { UUID } from "./types";
import type { PortalTheme } from "@/portal/types";

export type { PortalTheme };
export type TemplateId = PortalTheme["template"];

export interface PortalTemplate {
  id: TemplateId;
  label: string;
  description: string;
  theme: PortalTheme;
}

export interface SavedTheme {
  id: UUID;
  name: string;
  theme: PortalTheme;
  isDefault: boolean;
  updatedAt: string;
}

export interface ThemeAssignment {
  id: UUID;
  themeId: UUID;
  scope: "site" | "nas";
  targetId: UUID;
}

export interface PortalThemesOverview {
  templates: PortalTemplate[];
  themes: SavedTheme[];
  assignments: ThemeAssignment[];
  sites: { id: UUID; name: string }[];
  routers: { id: UUID; name: string; siteId: UUID | null }[];
}

export interface HotspotDevice {
  id: UUID;
  mac: string;
  label: string | null;
  lastSeenAt: string;
  boundAt: string;
}

export const portalThemesApi = {
  overview: () => api.get<PortalThemesOverview>("/portal-themes"),
  create: (input: { name: string; theme: PortalTheme; isDefault?: boolean }) => api.post<SavedTheme>("/portal-themes", input),
  update: (id: UUID, input: { name?: string; theme?: PortalTheme }) => api.patch<SavedTheme>(`/portal-themes/${id}`, input),
  makeDefault: (id: UUID) => api.post<SavedTheme>(`/portal-themes/${id}/default`),
  remove: (id: UUID) => api.del<{ removed: true }>(`/portal-themes/${id}`),
  /** `themeId: null` = inherit again (router → site → default). */
  assign: (scope: "site" | "nas", targetId: UUID, themeId: UUID | null) => api.put("/portal-themes/assignments", { scope, targetId, themeId }),
};

export const devicesApi = {
  forCustomer: (customerId: UUID) => api.list<HotspotDevice>(`/customers/${customerId}/devices`),
  removeForCustomer: (customerId: UUID, deviceId: UUID) => api.del<{ removed: true }>(`/customers/${customerId}/devices/${deviceId}`),
  mine: () => api.list<HotspotDevice>("/me/devices"),
  rename: (deviceId: UUID, label: string | null) => api.patch<HotspotDevice>(`/me/devices/${deviceId}`, { label }),
  removeMine: (deviceId: UUID) => api.del<{ removed: true }>(`/me/devices/${deviceId}`),
};
