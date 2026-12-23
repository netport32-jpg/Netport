import { api } from "./api";

export type IpPoolPurpose = "customer_static" | "infrastructure" | "other";
export interface IpPool {
  id: string;
  name: string;
  cidr: string;
  gateway: string | null;
  purpose: IpPoolPurpose;
  siteId: string | null;
  siteName: string | null;
  reserved: string[];
  notes: string | null;
  size: number;
  used: number;
  reservedCount: number;
  free: number;
  nextFree: string | null;
  firstHost: string;
  lastHost: string;
}
export interface IpAssignment {
  ip: string;
  serviceAccountId: string;
  username: string;
  customerId: string;
  customerName: string;
}
export interface IpPoolInput {
  name: string;
  cidr: string;
  gateway?: string | null;
  purpose?: IpPoolPurpose;
  reserved?: string[];
  notes?: string | null;
}

/** Network → IP addresses (backend/src/network/ipam.*). */
export const ipamApi = {
  list: () => api.get<{ data: IpPool[]; outsidePools: IpAssignment[]; duplicates: { ip: string; holders: string[] }[] }>("/ip-pools"),
  detail: (id: string) => api.get<{ id: string; cidr: string; assignments: IpAssignment[] }>(`/ip-pools/${id}`),
  create: (b: IpPoolInput) => api.post<IpPool>("/ip-pools", b),
  update: (id: string, b: IpPoolInput) => api.put<IpPool>(`/ip-pools/${id}`, b),
  remove: (id: string) => api.del(`/ip-pools/${id}`),
  assign: (b: { username: string; ip?: string | null; poolId?: string }) =>
    api.post<{ serviceAccountId: string; username: string; ip: string | null; previous: string | null }>("/ip-pools/assign", b),
};
