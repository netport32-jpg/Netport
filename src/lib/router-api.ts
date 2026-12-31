/**
 * Network management (staff): NAS devices, PPPoE/hotspot service accounts, customer CPE
 * routers and the access-command queue. Router/NAS passwords are write-only.
 * Wi-Fi changes and reboots are queued: the returned command moves through
 * queued → running / queued_at_device → applied | failed | skipped.
 */
import { api, newIdempotencyKey } from "./api";
import type { UUID } from "./types";
import type {
  ConfigCheck,
  ConnectionTestResult,
  CreatedRouter,
  CustomerRouter,
  CustomerRouterInput,
  NasDevice,
  NasInput,
  NasNetworkConfig,
  NasRole,
  OnboardingCommand,
  OnboardingStatus,
  RouterCommand,
  RouterIdentity,
  RouterSetupInfo,
  RouterSetupInput,
  RouterStatus,
  ServiceAccount,
  ServiceAccountInput,
  Site,
  SiteInput,
} from "./router-types";
import type { CustomerRouterDto } from "./types";

export const routerApi = {
  // NAS
  listNas: () => api.list<NasDevice>("/network/nas"),
  createNas: (input: NasInput) => api.post<NasDevice>("/network/nas", input),
  updateNas: (id: UUID, patch: Partial<NasInput>) => api.patch<NasDevice>(`/network/nas/${id}`, patch),
  /** `moveTo`: another router to take this one's customers (required when it has any). */
  deleteNas: (id: UUID, moveTo?: UUID) => api.del(`/network/nas/${id}${moveTo ? `?moveTo=${encodeURIComponent(moveTo)}` : ""}`),
  removalCheck: (id: UUID) => api.get<{ id: UUID; name: string; logins: number; customers: number }>(`/network/nas/${id}/removal-check`),
  testNas: (id: UUID) => api.post<ConnectionTestResult>(`/network/nas/${id}/test`),

  // Sites
  listSites: () => api.list<Site>("/network/sites"),
  createSite: (input: SiteInput) => api.post<Site>("/network/sites", input),
  updateSite: (id: UUID, patch: Partial<SiteInput>) => api.patch<Site>(`/network/sites/${id}`, patch),
  deleteSite: (id: UUID) => api.del(`/network/sites/${id}`),

  // Router setup (script onboarding)
  setupInfo: () => api.get<RouterSetupInfo>("/network/routers/setup-info"),
  checkConfig: (role: NasRole, networkConfig: NasNetworkConfig, expectedSubscribers?: number) =>
    api.post<ConfigCheck>("/network/routers/check-config", { role, networkConfig, expectedSubscribers }),
  setupRouter: (input: RouterSetupInput) => api.post<CreatedRouter>("/network/routers", input),
  /** New single-use command; earlier links stop working. */
  reissueSetupCommand: (nasId: UUID) => api.post<OnboardingCommand>(`/network/routers/${nasId}/onboarding-token`),
  onboardingStatus: (nasId: UUID) => api.get<OnboardingStatus>(`/network/routers/${nasId}/onboarding`),
  removalScript: (nasId: UUID) => api.get<{ script: string }>(`/network/routers/${nasId}/removal-script`),

  // Router keys
  identity: () => api.get<{ mode: "watch" | "enforce"; routers: RouterIdentity[] }>("/network/router-identity"),
  /** The old keys stay in use until the router connected with the new ones. */
  newKeys: (nasId: UUID) => api.post<OnboardingCommand>(`/network/routers/${nasId}/new-keys`),
  cancelNewKeys: (nasId: UUID) => api.del(`/network/routers/${nasId}/new-keys`),
  blockRouter: (nasId: UUID) => api.post(`/network/routers/${nasId}/block`),

  // Service accounts
  listServiceAccounts: (customerId: UUID) => api.list<ServiceAccount>(`/customers/${customerId}/service-accounts`),
  createServiceAccount: (input: ServiceAccountInput) => api.post<ServiceAccount>("/network/service-accounts", input),
  deleteServiceAccount: (id: UUID) => api.del(`/network/service-accounts/${id}`),
  /** Queues PPPoE/hotspot disable + active-session kick via access_commands. */
  suspendServiceAccount: (id: UUID) =>
    api.post<{ serviceAccount: ServiceAccount; command: RouterCommand }>(`/network/service-accounts/${id}/suspend`),
  /** Queues PPPoE/hotspot re-enable via access_commands. */
  restoreServiceAccount: (id: UUID) =>
    api.post<{ serviceAccount: ServiceAccount; command: RouterCommand }>(`/network/service-accounts/${id}/restore`),

  // Customer routers
  pageRouters: (q: { page?: number; limit?: number; status?: RouterStatus } = {}) => api.page<CustomerRouter>("/network/routers", { ...q }),
  listRouters: (status?: RouterStatus) => api.list<CustomerRouter>("/network/routers", { status }),
  getCustomerRouter: async (customerId: UUID) => (await api.get<{ router: CustomerRouterDto | null }>(`/customers/${customerId}/router`)).router,
  upsertCustomerRouter: (customerId: UUID, input: CustomerRouterInput) => api.put<CustomerRouterDto>(`/customers/${customerId}/router`, input),
  deleteCustomerRouter: (customerId: UUID) => api.del(`/customers/${customerId}/router`),
  changeWifiPassword: (customerId: UUID, newPassword: string, idempotencyKey: string = newIdempotencyKey()) =>
    api.post<RouterCommand>(`/customers/${customerId}/router/wifi-password`, { newPassword, idempotencyKey }),
  reboot: (customerId: UUID) => api.post<RouterCommand>(`/customers/${customerId}/router/reboot`),

  // Commands
  listCommands: (q: { customerId?: UUID; status?: "queued" | "running" | "applied" | "failed" | "skipped"; limit?: number } = {}) =>
    api.list<RouterCommand>("/network/commands", { ...q }),
  getCommand: (id: UUID) => api.get<RouterCommand>(`/network/commands/${id}`),
};

export function scorePassword(p: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  let score = 0;
  if (p.length >= 8) score++;
  if (p.length >= 12) score++;
  if (/[A-Z]/.test(p) && /[a-z]/.test(p)) score++;
  if (/\d/.test(p) && /[^A-Za-z0-9]/.test(p)) score++;
  const labels = ["Too short", "Weak", "Fair", "Strong", "Excellent"] as const;
  return { score: Math.min(4, score) as 0 | 1 | 2 | 3 | 4, label: labels[Math.min(4, score)] };
}
