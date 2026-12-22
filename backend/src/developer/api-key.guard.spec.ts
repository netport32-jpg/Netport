jest.mock('../config/env', () => ({ env: { TOKEN_HASH_SECRET: 'test-secret-test-secret-test-secret', DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') } }));
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { als } from '../common/context';
import { newApiKey } from './api-keys';
import { ApiKeyGuard, RATE_LIMIT } from './api-key.guard';

const TENANT = '11111111-1111-4111-8111-111111111111';

function setup(scopes: string[], status = 'active') {
  const k = newApiKey();
  const row = { id: `key-${k.prefix}`, tenantId: TENANT, name: 'Test', hash: k.hash, scopes, expiresAt: null, lastUsedAt: new Date(), tenantName: 'Acme', tenantStatus: status };
  const chain = { from: () => chain, innerJoin: () => chain, where: () => Promise.resolve([row]), set: () => chain };
  const db = { asSystem: (fn: (tx: unknown) => unknown) => Promise.resolve(fn({ select: () => chain, update: () => chain })) };
  return { key: k.key, guard: new ApiKeyGuard(new Reflector(), db as never) };
}

function ctx(key: string | null, needed: string[] = []) {
  const headers: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  const req = { header: (h: string) => headers[h.toLowerCase()], ip: '1.2.3.4' } as Record<string, unknown>;
  const res = { setHeader: jest.fn() };
  const handler = () => undefined;
  Reflect.defineMetadata('np:api-scopes', needed, handler);
  return {
    req,
    c: { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }), getHandler: () => handler, getClass: () => class {} } as unknown as ExecutionContext,
  };
}

const inStore = <T>(fn: () => Promise<T>) => als.run({ requestId: 'r' }, async () => ({ out: await fn(), store: als.getStore()! }));

describe('ApiKeyGuard', () => {
  it('accepts a valid key and scopes the request to its ISP', async () => {
    const { key, guard } = setup(['customers:read']);
    const { req, c } = ctx(key, ['customers:read']);
    const { out, store } = await inStore(() => guard.canActivate(c));
    expect(out).toBe(true);
    expect(store.tenantId).toBe(TENANT);
    expect(store.bypassRls).toBe(false);
    expect((req.apiKey as { tenantName: string }).tenantName).toBe('Acme');
  });

  it('rejects missing, malformed and wrong keys', async () => {
    const { key, guard } = setup(['customers:read']);
    await expect(guard.canActivate(ctx(null).c)).rejects.toMatchObject({ response: { error: 'API_KEY_MISSING' } });
    await expect(guard.canActivate(ctx('np_live_nope').c)).rejects.toMatchObject({ response: { error: 'API_KEY_MISSING' } });
    const wrong = key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A');
    await expect(guard.canActivate(ctx(wrong).c)).rejects.toMatchObject({ response: { error: 'API_KEY_INVALID' } });
  });

  it('refuses a route the key has no scope for', async () => {
    const { key, guard } = setup(['plans:read']);
    await expect(guard.canActivate(ctx(key, ['customers:write']).c)).rejects.toMatchObject({ response: { error: 'API_SCOPE_MISSING' } });
  });

  it('refuses keys of a suspended ISP', async () => {
    const { key, guard } = setup(['plans:read'], 'suspended');
    await expect(guard.canActivate(ctx(key).c)).rejects.toMatchObject({ response: { error: 'API_KEY_INVALID' } });
  });

  it(`limits each key to ${RATE_LIMIT} requests a minute`, async () => {
    const { key, guard } = setup(['plans:read']);
    for (let i = 0; i < RATE_LIMIT; i++) await guard.canActivate(ctx(key).c);
    await expect(guard.canActivate(ctx(key).c)).rejects.toMatchObject({ response: { error: 'RATE_LIMITED' } });
  });
});
