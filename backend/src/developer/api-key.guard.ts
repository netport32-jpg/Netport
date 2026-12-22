import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { eq, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { currentStore } from '../common/context';
import { AppError, forbidden, unauthorized } from '../common/errors';
import { HttpStatus } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { apiKeys, tenants } from '../database/schema';
import { keyMatches, prefixOf, type ApiScope } from './api-keys';

export const API_SCOPES_KEY = 'np:api-scopes';
/** Scopes the API key must hold for this route (all of them). */
export const RequireScopes = (...scopes: ApiScope[]) => SetMetadata(API_SCOPES_KEY, scopes);

export interface ApiKeyContext {
  id: string;
  tenantId: string;
  tenantName: string;
  name: string;
  scopes: ReadonlySet<string>;
}

export type ApiRequest = Request & { apiKey?: ApiKeyContext };

interface CachedKey {
  ctx: ApiKeyContext;
  hash: string;
  expiresAt: number | null;
  lastUsedAt: number;
  loadedAt: number;
}

const CACHE_MS = 30_000;
/** Requests per key per minute. */
export const RATE_LIMIT = 300;
const LOCKED = new Set(['suspended', 'purge_scheduled', 'deleted', 'cancelled']);

/**
 * Authenticates /v1 calls with `Authorization: Bearer np_live_…` and scopes every database
 * query to the key's ISP (RLS). Keys are cached for 30 s; revoking clears this process's cache.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private static readonly cache = new Map<string, CachedKey>();
  private static readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly reflector: Reflector,
    private readonly db: DatabaseService,
  ) {}

  static forget(prefix: string) {
    ApiKeyGuard.cache.delete(prefix);
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<ApiRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const header = req.header('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    const key = scheme?.toLowerCase() === 'bearer' ? token : req.header('x-api-key');
    const prefix = key ? prefixOf(key) : null;
    if (!key || !prefix) throw unauthorized('Send your API key as "Authorization: Bearer np_live_…"', 'API_KEY_MISSING');

    const now = Date.now();
    let entry = ApiKeyGuard.cache.get(prefix);
    if (!entry || now - entry.loadedAt > CACHE_MS) {
      entry = await this.load(prefix);
      if (entry) ApiKeyGuard.cache.set(prefix, entry);
      else ApiKeyGuard.cache.delete(prefix);
    }
    if (!entry || !keyMatches(key, entry.hash)) throw unauthorized('This API key is not valid or was revoked', 'API_KEY_INVALID');
    if (entry.expiresAt && entry.expiresAt <= now) throw unauthorized('This API key has expired', 'API_KEY_EXPIRED');

    // Fixed one-minute window per key.
    const w = ApiKeyGuard.windows.get(entry.ctx.id);
    const win = !w || now - w.start >= 60_000 ? { start: now, count: 0 } : w;
    win.count++;
    ApiKeyGuard.windows.set(entry.ctx.id, win);
    res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT - win.count)));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((win.start + 60_000) / 1000)));
    if (win.count > RATE_LIMIT) {
      res.setHeader('Retry-After', String(Math.ceil((win.start + 60_000 - now) / 1000)));
      throw new AppError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', `Slow down: at most ${RATE_LIMIT} requests a minute per key`);
    }

    const needed = this.reflector.getAllAndOverride<ApiScope[] | undefined>(API_SCOPES_KEY, [ctx.getHandler(), ctx.getClass()]) ?? [];
    const missing = needed.filter((s) => !entry.ctx.scopes.has(s));
    if (missing.length) throw forbidden(`This API key is missing the scope: ${missing.join(', ')}`, 'API_SCOPE_MISSING');

    if (now - entry.lastUsedAt > 5 * 60_000) {
      entry.lastUsedAt = now;
      const ip = req.ip ?? null;
      void this.db
        .asSystem((tx) => tx.update(apiKeys).set({ lastUsedAt: new Date(now), lastUsedIp: ip }).where(eq(apiKeys.id, entry.ctx.id)))
        .catch(() => undefined);
    }

    req.apiKey = entry.ctx;
    const store = currentStore();
    if (store) {
      store.tenantId = entry.ctx.tenantId;
      store.bypassRls = false;
      store.principal = undefined;
    }
    return true;
  }

  private async load(prefix: string): Promise<CachedKey | undefined> {
    const [k] = await this.db.asSystem((tx) =>
      tx
        .select({
          id: apiKeys.id,
          tenantId: apiKeys.tenantId,
          name: apiKeys.name,
          hash: apiKeys.keyHash,
          scopes: apiKeys.scopes,
          expiresAt: apiKeys.expiresAt,
          lastUsedAt: apiKeys.lastUsedAt,
          tenantName: tenants.name,
          tenantStatus: tenants.status,
        })
        .from(apiKeys)
        .innerJoin(tenants, eq(tenants.id, apiKeys.tenantId))
        .where(sql`${apiKeys.prefix} = ${prefix} and ${apiKeys.revokedAt} is null and ${tenants.deletedAt} is null`),
    );
    if (!k || LOCKED.has(k.tenantStatus)) return undefined;
    return {
      ctx: { id: k.id, tenantId: k.tenantId, tenantName: k.tenantName, name: k.name, scopes: new Set(k.scopes) },
      hash: k.hash,
      expiresAt: k.expiresAt?.getTime() ?? null,
      lastUsedAt: k.lastUsedAt?.getTime() ?? 0,
      loadedAt: Date.now(),
    };
  }
}
