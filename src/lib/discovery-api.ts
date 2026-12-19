/**
 * Switching from another billing system (MASTER_PLAN §29): a read-only discovery command,
 * a report of what's on the router, a profile → package import, and a reversible cutover script.
 */
import { api } from "./api";
import type { UUID } from "./types";

export type DiscoveryStatus = "pending" | "receiving" | "ready" | "failed" | "imported";

export interface Discovery {
  id: UUID;
  nasId: UUID | null;
  status: DiscoveryStatus;
  error: string | null;
  expiresAt: string;
  fetchedAt: string | null;
  completedAt: string | null;
  importedAt: string | null;
  importSummary: ImportSummary | null;
  createdAt: string;
}

export type ForeignKind = "radius" | "vpn" | "scheduler" | "script" | "walled_garden" | "hotspot_portal" | "router_user";

export interface DiscoveryReport {
  router: { identity: string | null; version: string | null; model: string | null; serial: string | null };
  foreign: { kind: ForeignKind; label: string; detail: string; path: string }[];
  usesRadius: { ppp: boolean; hotspot: boolean };
  network: {
    bridges: string[];
    addresses: { address: string; interface: string }[];
    pools: { name: string; ranges: string }[];
    dhcpServers: { name: string; interface: string; pool: string | null }[];
    pppoeServers: { service: string; interface: string }[];
    hotspotServers: { name: string; interface: string; profile: string | null }[];
  };
  profiles: { name: string; rateLimit: string | null; speedMbps: number | null; users: number }[];
  pppUsers: {
    username: string;
    profile: string | null;
    service: string;
    disabled: boolean;
    comment: string | null;
    phoneGuess: string | null;
    nameGuess: string | null;
    remoteAddress: string | null;
  }[];
  hotspotUsers: number;
  netportItems: number;
}

export interface CutoverPlan {
  steps: { kind: ForeignKind; label: string; detail: string; disable: string | null; enable: string | null; manual: string | null }[];
  script: string;
  rollback: string;
  warnings: string[];
}

export interface DiscoveryDetail {
  discovery: Discovery;
  report: DiscoveryReport | null;
  plan: {
    profiles: { profile: string; suggestedPlanId: UUID | null }[];
    existingUsernames: string[];
    plans: { id: UUID; name: string; speedMbps: number; price: number }[];
    cutover: CutoverPlan;
  } | null;
}

export interface ImportInput {
  nasId?: UUID;
  profiles: { profile: string; planId: UUID }[];
  users: { username: string; phone: string; fullName?: string }[];
  serviceUntil?: string | null;
}

export interface ImportSummary {
  created: number;
  linkedExisting: number;
  skippedExisting: number;
  errors: { username: string; message: string }[];
}

export const discoveryApi = {
  create: (nasId?: UUID | null) => api.post<{ discovery: Discovery; command: string; expiresAt: string }>("/network/discoveries", { nasId: nasId ?? null }),
  list: () => api.list<Discovery>("/network/discoveries"),
  get: (id: UUID) => api.get<DiscoveryDetail>(`/network/discoveries/${id}`),
  import: (id: UUID, input: ImportInput) => api.post<ImportSummary>(`/network/discoveries/${id}/import`, input),
};
