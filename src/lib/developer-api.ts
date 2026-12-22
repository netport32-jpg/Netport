import { api, API_BASE } from "@/lib/api";

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  active: boolean;
  consecutiveFailures: number;
  disabledReason: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  createdAt: string;
}

export interface WebhookDelivery {
  id: string;
  eventId: string;
  event: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  payload: Record<string, unknown>;
}

export interface DevCatalog {
  scopes: { id: string; label: string }[];
  events: { id: string; label: string }[];
}

/** Where developers send requests: the API host plus /v1. */
export const PUBLIC_API_BASE = `${API_BASE}/v1`;

export const developerApi = {
  catalog: () => api.get<DevCatalog>("/developers/catalog"),
  keys: () => api.get<ApiKey[]>("/developers/keys"),
  createKey: (b: { name: string; scopes: string[]; expiresAt?: string | null }) => api.post<ApiKey & { key: string }>("/developers/keys", b),
  revokeKey: (id: string) => api.del(`/developers/keys/${id}`),
  webhooks: () => api.get<WebhookEndpoint[]>("/developers/webhooks"),
  createWebhook: (b: { url: string; description?: string | null; events: string[] }) => api.post<WebhookEndpoint & { secret: string }>("/developers/webhooks", b),
  updateWebhook: (id: string, b: Partial<{ url: string; description: string | null; events: string[]; active: boolean }>) => api.patch<WebhookEndpoint>(`/developers/webhooks/${id}`, b),
  rotateSecret: (id: string) => api.post<WebhookEndpoint & { secret: string }>(`/developers/webhooks/${id}/rotate-secret`),
  deleteWebhook: (id: string) => api.del(`/developers/webhooks/${id}`),
  deliveries: (id: string) => api.get<WebhookDelivery[]>(`/developers/webhooks/${id}/deliveries`),
  redeliver: (id: string) => api.post(`/developers/deliveries/${id}/redeliver`),
  test: (id: string) => api.post<{ ok: boolean; statusCode: number | null; error: string | null; ms: number }>(`/developers/webhooks/${id}/test`),
};
