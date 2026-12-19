/**
 * Payment routing (MASTER_PLAN §4.7): which of the ISP's own M-Pesa accounts each site, router or
 * customer collects into. First match wins: customer → router → site → default account.
 */
import { api } from "./api";
import type { UUID } from "./types";

export interface RoutingAccount {
  id: UUID;
  displayName: string;
  type: "paybill" | "till";
  shortcode: string;
  tillNumber: string | null;
  isDefault: boolean;
  isActive: boolean;
}

export interface RoutingTable {
  accounts: RoutingAccount[];
  sites: { id: UUID; name: string; collectionAccountId: UUID | null }[];
  routers: { id: UUID; name: string; siteId: UUID | null; collectionAccountId: UUID | null }[];
  customerOverrides: number;
}

export type RouteTarget = "site" | "router" | "customer";
export type CollectionsGroup = "account" | "router" | "site";

export interface CollectionsReport {
  groupBy: CollectionsGroup;
  from: string;
  to: string;
  total: number;
  rows: { key: UUID | null; label: string; received: number; count: number }[];
}

export const paymentRoutingApi = {
  table: () => api.get<RoutingTable>("/payments/routes"),
  /** `null` clears the override so the next rule applies. */
  set: (target: RouteTarget, id: UUID, collectionAccountId: UUID | null) =>
    api.put<{ target: RouteTarget; id: UUID; collectionAccountId: UUID | null }>("/payments/routes", { target, id, collectionAccountId }),
  collections: (q: { groupBy: CollectionsGroup; from: string; to: string }) => api.get<CollectionsReport>("/payments/collections", q),
};

/** "Paybill 600111" / "Till 700223" */
export const accountNumberLabel = (a: Pick<RoutingAccount, "type" | "shortcode" | "tillNumber">) =>
  a.type === "till" ? `Till ${a.tillNumber ?? a.shortcode}` : `Paybill ${a.shortcode}`;
