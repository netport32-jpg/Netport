import { api } from "@/lib/api";
import type { Page } from "@/lib/types";

export type MapNodeKind = "olt" | "cabinet" | "splitter" | "closure" | "pole" | "tower" | "ap" | "other";
export type MapRouteKind = "backbone" | "distribution" | "drop" | "wireless";
export type MapRouteStatus = "planned" | "live" | "damaged";

export interface MapNode {
  id: string;
  kind: MapNodeKind;
  name: string;
  latitude: number;
  longitude: number;
  siteId: string | null;
  ports: number | null;
  portsUsed: number | null;
  notes: string;
  updatedAt: string;
}

export interface MapRoute {
  id: string;
  name: string;
  kind: MapRouteKind;
  status: MapRouteStatus;
  path: [number, number][];
  lengthM: number;
  cores: number | null;
  fromNodeId: string | null;
  toNodeId: string | null;
  notes: string;
  updatedAt: string;
}

export interface NetworkMap {
  sites: { id: string; name: string; latitude: number | null; longitude: number | null; routers: number; down: number }[];
  nodes: MapNode[];
  routes: MapRoute[];
  /** name/accountNumber are null for staff without "Find a customer". */
  customers: MapCustomer[];
  totals: { fibreM: number; splitterPortsFree: number; damaged: number };
}

export type CustomerLocationSource = "install" | "customer" | "staff" | "import";

export interface MapCustomer {
  /** Null for staff without "See home locations": the dot is then rounded to ~100 m and not clickable. */
  id: string | null;
  name: string | null;
  accountNumber: string | null;
  latitude: number;
  longitude: number;
  status: string;
  online: boolean;
  mapNodeId: string | null;
  source: CustomerLocationSource | null;
}

export interface CustomerLocation {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  source: CustomerLocationSource | null;
  at: string | null;
  /** Neighbourhood code (~1 km), shared by nearby homes. */
  area: string | null;
}

export const LOCATION_SOURCE_LABELS: Record<CustomerLocationSource, string> = {
  install: "Technician's check-in at the home",
  customer: "Shared by the customer from their phone",
  staff: "Pinned by staff",
  import: "Imported",
};

export interface OutageArea {
  key: string;
  kind: "node" | "area";
  label: string;
  mapNodeId: string | null;
  latitude: number;
  longitude: number;
  total: number;
  online: number;
  offline: number;
  tickets24h: number;
  likelihood: "likely" | "possible" | "normal";
  offlineCustomers: { id: string; name: string | null; accountNumber: string | null }[];
}

export type EquipmentKind = "router" | "onu" | "cpe" | "switch" | "radio" | "olt" | "cable" | "other";
export type EquipmentStatus = "in_stock" | "with_technician" | "installed" | "faulty" | "retired";

export interface EquipmentItem {
  id: string;
  kind: EquipmentKind;
  model: string;
  serial: string | null;
  mac: string | null;
  status: EquipmentStatus;
  customerId: string | null;
  siteId: string | null;
  staffId: string | null;
  costKes: number | null;
  notes: string;
  updatedAt: string;
  customerName: string | null;
  siteName: string | null;
  staffName: string | null;
}

export type EquipmentInput = Partial<Omit<EquipmentItem, "id" | "updatedAt" | "customerName" | "siteName" | "staffName">>;

export interface CustomerDevice {
  id: string;
  customerId: string;
  customerName: string;
  accountNumber: string;
  vendor: string;
  model: string;
  serial: string;
  adapter: string;
  ssid: string;
  status: "online" | "offline" | "unknown";
  firmware?: string;
  lastSeenAt?: string;
  selfServiceSupported: boolean;
}

export interface AgentSales {
  range: { from: string; to: string; days: number; bucket: "day" | "week" | "month"; timezone: string };
  agents: {
    id: string;
    name: string;
    phone: string;
    model: string;
    status: string;
    given: number;
    used: number;
    usedValue: number;
    unsold: number;
    unsoldValue: number;
    paidToYou: number;
    lastSale: string | null;
    packages: { planId: string | null; name: string; given: number; used: number; unsold: number }[];
  }[];
  totals: { given: number; used: number; usedValue: number; unsold: number; paidToYou: number };
  series: { bucket: string; used: number }[];
}

export type CollectionStatus = "waiting" | "collected" | "lost" | "written_off" | "came_back" | "moved";
/** The ISP's equipment at a customer who left. */
export interface EquipmentCollection {
  id: string;
  status: CollectionStatus;
  kind: EquipmentKind;
  model: string;
  serial: string | null;
  leftReason: "deleted" | "cancelled" | "lapsed";
  leftAt: string;
  daysWaiting: number;
  resolvedAt: string | null;
  /** Phone and address only for staff who may look customers up. */
  customer: { id: string; name: string; accountNumber: string; deleted: boolean; phone: string | null; address: string | null } | null;
  job: { id: string; ref: string; status: string; open: boolean; technician: string | null; scheduledStart: string | null; scheduledEnd: string | null } | null;
}
export interface CollectionEvent {
  id: string;
  type: string;
  by: string | null;
  note: string | null;
  data: unknown;
  at: string;
}
export const COLLECTION_STATUS_LABELS: Record<CollectionStatus, string> = {
  waiting: "To collect",
  collected: "Collected",
  lost: "Lost",
  written_off: "Written off",
  came_back: "Customer came back",
  moved: "Moved in the equipment list",
};
export const LEFT_REASON_LABELS: Record<EquipmentCollection["leftReason"], string> = {
  deleted: "Customer removed",
  cancelled: "Plan cancelled",
  lapsed: "Not paid for a long time",
};

export const MAP_NODE_LABELS: Record<MapNodeKind, string> = {
  olt: "OLT",
  cabinet: "Street cabinet",
  splitter: "Splitter",
  closure: "Joint closure",
  pole: "Pole",
  tower: "Mast / tower",
  ap: "Wireless access point",
  other: "Other",
};
export const MAP_ROUTE_LABELS: Record<MapRouteKind, string> = {
  backbone: "Backbone fibre",
  distribution: "Distribution fibre",
  drop: "Drop cable (to a home)",
  wireless: "Wireless link",
};
export const EQUIPMENT_LABELS: Record<EquipmentKind, string> = {
  router: "Router",
  onu: "ONU / ONT",
  cpe: "Customer radio (CPE)",
  switch: "Switch",
  radio: "Base station radio",
  olt: "OLT",
  cable: "Cable / drum",
  other: "Other",
};
export const EQUIPMENT_STATUS_LABELS: Record<EquipmentStatus, string> = {
  in_stock: "In the store",
  with_technician: "With a technician",
  installed: "Installed",
  faulty: "Faulty",
  retired: "Retired",
};

export const infraApi = {
  map: () => api.get<NetworkMap>("/network/map"),
  outageAreas: () => api.get<{ areas: OutageArea[]; located: number; unlocated: number }>("/network/outage-areas"),
  setCustomerLocation: (customerId: string, b: { latitude: number; longitude: number; accuracyM?: number | null }) =>
    api.put<{ location: CustomerLocation | null; mapNodeId: string | null }>(`/customers/${customerId}/location`, b),
  /** Ask the customer to share their home location from the app (notice + SMS with a link). */
  requestCustomerLocation: (customerId: string, ticketId?: string | null) =>
    api.post<{ requestedAt: string }>(`/customers/${customerId}/location-request`, ticketId ? { ticketId } : {}),
  clearCustomerLocation: (customerId: string) => api.del<{ location: null; mapNodeId: string | null }>(`/customers/${customerId}/location`),
  setCustomerMapNode: (customerId: string, mapNodeId: string | null) =>
    api.put<{ location: CustomerLocation | null; mapNodeId: string | null }>(`/customers/${customerId}/map-node`, { mapNodeId }),
  createNode: (b: Omit<MapNode, "id" | "updatedAt" | "siteId" | "notes"> & { notes?: string }) => api.post<MapNode>("/network/map/nodes", b),
  updateNode: (id: string, b: Partial<MapNode>) => api.patch<MapNode>(`/network/map/nodes/${id}`, b),
  deleteNode: (id: string) => api.del(`/network/map/nodes/${id}`),
  createRoute: (b: Pick<MapRoute, "name" | "kind" | "path"> & Partial<Pick<MapRoute, "status" | "cores" | "notes">>) => api.post<MapRoute>("/network/map/routes", b),
  updateRoute: (id: string, b: Partial<Pick<MapRoute, "name" | "kind" | "status" | "cores" | "notes">>) => api.patch<MapRoute>(`/network/map/routes/${id}`, b),
  deleteRoute: (id: string) => api.del(`/network/map/routes/${id}`),
  equipment: (q: { page?: number; status?: EquipmentStatus; kind?: EquipmentKind; search?: string }) =>
    api.get<Page<EquipmentItem> & { summary: Partial<Record<EquipmentStatus, { count: number; valueKes: number }>> }>("/network/equipment", { limit: 50, ...q }),
  createItem: (b: EquipmentInput) => api.post<EquipmentItem>("/network/equipment", b),
  updateItem: (id: string, b: EquipmentInput) => api.patch<EquipmentItem>(`/network/equipment/${id}`, b),
  deleteItem: (id: string) => api.del(`/network/equipment/${id}`),
  collections: (q: { show: "waiting" | "closed"; page?: number }) => api.page<EquipmentCollection>("/network/equipment/collections", { limit: 50, ...q }),
  collectionHistory: (id: string) => api.get<CollectionEvent[]>(`/network/equipment/collections/${id}/history`),
  bookCollection: (id: string, b: { assigneeId?: string | null; scheduledStart?: string | null; scheduledEnd?: string | null; note?: string | null }) =>
    api.post<{ jobId: string; ref: string }>(`/network/equipment/collections/${id}/job`, b),
  closeCollection: (id: string, b: { outcome: "collected" | "lost" | "written_off"; condition?: "good" | "faulty"; note?: string | null }) =>
    api.post(`/network/equipment/collections/${id}/close`, b),
  devices: (q: { page?: number; status?: CustomerDevice["status"]; search?: string }) =>
    api.get<Page<CustomerDevice> & { summary: Partial<Record<CustomerDevice["status"], number>> }>("/network/routers", { limit: 50, ...q }),
  reboot: (customerId: string) => api.post<{ commandId: string }>(`/customers/${customerId}/router/reboot`),
  agents: (f: { from: string; to: string }) => api.get<AgentSales>("/analytics/agents", f),
};

export const formatMetres = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10_000 ? 0 : 1)} km` : `${m} m`);
