import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Principal } from './principal';
import type { Tx } from '../database/database.service';

export interface RequestStore {
  requestId: string;
  principal?: Principal;
  /** Tenant used for RLS (`app.tenant_id`). Derived from the token for authenticated calls. */
  tenantId?: string;
  /** Platform/system work that must see across tenants (`app.bypass_rls`). */
  bypassRls?: boolean;
  tx?: Tx;
  ip?: string;
  userAgent?: string;
  /** Browser Origin header: the WebAuthn relying party is derived from it. */
  origin?: string;
}

export const als = new AsyncLocalStorage<RequestStore>();

export function currentStore(): RequestStore | undefined {
  return als.getStore();
}

export function requestId(): string | undefined {
  return als.getStore()?.requestId;
}

export function runWithStore<T>(store: Partial<RequestStore>, fn: () => Promise<T>): Promise<T> {
  const base = als.getStore();
  return als.run({ requestId: base?.requestId ?? randomUUID(), ...store, tx: undefined }, fn);
}

/** Run background work for one tenant (RLS scoped). */
export function runForTenant<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return runWithStore({ tenantId, bypassRls: false, principal: undefined }, fn);
}

/** Run platform/system work that legitimately crosses tenants (webhook routing, sweeps). */
export function runAsSystem<T>(fn: () => Promise<T>): Promise<T> {
  return runWithStore({ bypassRls: true, tenantId: undefined }, fn);
}
