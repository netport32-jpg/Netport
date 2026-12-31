/**
 * Network types: NAS devices (core routers), PPPoE/hotspot service accounts and customer
 * CPE routers. Mirrors backend/src/network DTOs. Secrets are never returned — only
 * `{ configured }` flags.
 */

import type { CustomerRouterDto, ISODate, RouterCommand, RouterCommandStatus, UUID } from "./types";

export type { RouterCommand, RouterCommandStatus };

export type RouterVendor = "mikrotik" | "tplink" | "huawei" | "zte" | "generic";
export type RouterStatus = "online" | "offline" | "unknown";
export type RouterAdapterKind = CustomerRouterDto["adapter"];

/** Result of a vendor adapter command (Wi-Fi change, reboot, etc.). */
export interface RouterAdapterResult {
  ok: boolean;
  message: string;
}

/** Vendor-specific CPE integration contract used by `integrations/routers`. */
export interface RouterAdapter {
  vendor: RouterVendor;
  changeWifiPassword(router: CustomerRouter, newPassword: string): Promise<RouterAdapterResult>;
  rebootRouter(router: CustomerRouter): Promise<RouterAdapterResult>;
}

/** Row of GET /network/routers (router DTO + the customer it belongs to). */
export interface CustomerRouter extends CustomerRouterDto {
  customerName: string;
  accountNumber: string;
}

/** Body of PUT /customers/:customerId/router. `apiPassword` is write-only. */
export interface CustomerRouterInput {
  vendor: RouterVendor;
  model?: string;
  serial?: string;
  adapter?: RouterAdapterKind;
  managementIp?: string | null;
  managementPort?: number | null;
  managementUseTls?: boolean;
  apiUsername?: string | null;
  apiPassword?: string | null;
  acsDeviceId?: string | null;
  wifiInterface?: string | null;
  ssid?: string;
}

/** What a core router serves. `core` routes only (no subscriber services). */
export type NasRole = "pppoe" | "hotspot" | "both" | "core";
/** radius: logins decided by NetPort RADIUS (recommended). api: secrets pushed over the RouterOS API. */
export type NasMode = "radius" | "api";
export type NasOnboarding = "manual" | "pending" | "registered" | "adopted";

export interface NasDevice {
  id: UUID;
  name: string;
  vendor: string;
  host: string;
  port: number;
  useTls: boolean;
  apiUsername: string;
  apiPassword: { configured: boolean };
  siteId: UUID | null;
  role: NasRole;
  mode: NasMode;
  onboarding: NasOnboarding;
  tunnelIp: string | null;
  routerOsVersion: string | null;
  boardName: string | null;
  collectionAccountId: UUID | null;
  lastHeartbeatAt: ISODate | null;
  status: RouterStatus;
  lastSeenAt: ISODate | null;
  lastError: string | null;
  /** The saved list that lets paid-up customers in while NetPort can't be reached; null if the router has none. */
  survival: { at: ISODate; customers: number } | null;
  createdAt: ISODate;
}

export type SiteKind = "pop" | "tower" | "estate" | "building" | "hotspot_venue" | "office";

export interface Site {
  id: UUID;
  name: string;
  kind: SiteKind;
  county: string | null;
  latitude: number | null;
  longitude: number | null;
  notes: string | null;
  routerCount: number;
  createdAt: ISODate;
}

export interface SiteInput {
  name: string;
  kind?: SiteKind;
  county?: string | null;
  notes?: string | null;
}

/** Router network design; mirrors backend network-config.ts. */
export interface NasNetworkConfig {
  wanInterface: string;
  wan2Interface: string | null;
  pppoe: { interface: string; poolCidr: string } | null;
  hotspot: { interface: string; poolCidr: string; dnsName: string; leaseTime: string } | null;
  dnsServers: string[];
}

export interface ConfigIssue {
  level: "error" | "warning";
  field: string;
  message: string;
}

export interface ConfigCheck {
  config: NasNetworkConfig;
  issues: ConfigIssue[];
}

export interface RouterSetupInfo {
  /** False when the server has no hubs configured: the wizard can't finish. */
  available: boolean;
  tunnelCidr: string;
  tokenTtlMinutes: number;
  defaults: Record<"pppoe" | "hotspot" | "both", NasNetworkConfig>;
}

export interface RouterSetupInput {
  name: string;
  siteId?: UUID | null;
  role: NasRole;
  mode?: NasMode;
  networkConfig?: NasNetworkConfig;
  expectedSubscribers?: number;
}

/** How NetPort's record of a router's tunnel key compares with the hubs'. */
export type RouterKeyState = "match" | "never_connected" | "missing_on_hub" | "different" | "duplicate" | "blocked" | "not_checked" | "no_key";

export interface RouterIdentity {
  id: UUID;
  name: string;
  mode: NasMode;
  tunnelIp: string | null;
  state: RouterKeyState;
  keyConfirmedAt: ISODate | null;
  needsNewKey: boolean;
  change: { state: "waiting" | "pending"; startedAt: ISODate } | null;
  oldKeyEndsAt: ISODate | null;
  blocked: { at: ISODate; hubs: { name: string; confirmed: boolean }[] } | null;
  /** Requests of the last 7 days: what the router said about itself against what the hub proved. */
  week: { matched: number; unknownAddress: number; otherRouter: number; missing: number; refused: number; lastClaimed: string | null };
  lastSeenAt: ISODate | null;
}

/** One-line command to paste into the router terminal. Single use; expires. */
export interface OnboardingCommand {
  command: string;
  expiresAt: ISODate;
}

export interface CreatedRouter extends OnboardingCommand {
  router: NasDevice;
  warnings: ConfigIssue[];
}

export interface OnboardingStatus {
  nasId: UUID;
  onboarding: NasOnboarding;
  tokenExpiresAt: ISODate | null;
  checks: { key: "script" | "registered" | "heartbeat"; label: string; done: boolean }[];
  router: {
    version: string | null;
    board: string | null;
    serial: string | null;
    tunnelIp: string | null;
    lastHeartbeatAt: ISODate | null;
    online: boolean;
  };
  lastSample: {
    at: ISODate;
    cpuLoad: number | null;
    uptimeSeconds: number | null;
    activePppoe: number | null;
    activeHotspot: number | null;
  } | null;
  lastError: string | null;
}

export interface NasInput {
  name: string;
  host: string;
  port?: number;
  useTls?: boolean;
  apiUsername: string;
  apiPassword: string;
}

export interface ServiceAccount {
  id: UUID;
  customerId: UUID;
  nasId: UUID;
  type: "pppoe" | "hotspot";
  username: string;
  profile: string | null;
  status: string;
  lastSyncedAt: ISODate | null;
  createdAt: ISODate;
}

export interface ServiceAccountInput {
  customerId: UUID;
  nasId: UUID;
  type: "pppoe" | "hotspot";
  username: string;
  profile?: string | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
}
