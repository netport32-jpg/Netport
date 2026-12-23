import { EntitlementsService } from '../entitlements/entitlements.service';
import { Injectable, Logger } from '@nestjs/common';
import { and, count, countDistinct, desc, eq, gte, ne, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { accessCommands, customers, nasDevices, routerCpes, serviceAccounts } from '../database/schema';
import { encryptSecret } from '../common/crypto';
import { CredentialsService } from './credentials/credentials.service';
import { env } from '../config/env';
import { badRequest, conflict, isUniqueViolation, notFound, tooMany } from '../common/errors';
import { offsetOf, paged } from '../common/pagination';
import { AccessQueueService } from './access-queue.service';
import { HubClient } from './hub.client';
import { RouterAdapterFactory, RouterError, restTargetOf } from './adapters';

export const WIFI_CHANGES_PER_HOUR = 3;

type NasRow = typeof nasDevices.$inferSelect;
type CpeRow = typeof routerCpes.$inferSelect;
type CommandRow = typeof accessCommands.$inferSelect;
type ServiceAccountRow = typeof serviceAccounts.$inferSelect;

export function toNasDto(n: NasRow) {
  return {
    id: n.id,
    name: n.name,
    vendor: n.vendor,
    host: n.host,
    port: n.port,
    useTls: n.useTls,
    apiUsername: n.apiUsername,
    apiPassword: { configured: !!n.apiPasswordEnc },
    siteId: n.siteId,
    role: n.role,
    mode: n.mode,
    onboarding: n.onboarding,
    tunnelIp: n.tunnelIp,
    routerOsVersion: n.routerOsVersion,
    boardName: n.boardName,
    collectionAccountId: n.collectionAccountId,
    lastHeartbeatAt: n.lastHeartbeatAt?.toISOString() ?? null,
    /** Customers the router can let in by itself if NetPort can't be reached. */
    survival: n.mode === 'radius' && n.facts.graceAt ? { at: n.facts.graceAt, customers: n.facts.graceCount ?? 0 } : null,
    // Script-onboarded routers report in; silence beyond the window means offline.
    status:
      n.onboarding === 'adopted' && (!n.lastHeartbeatAt || Date.now() - n.lastHeartbeatAt.getTime() > env.ROUTER_HEARTBEAT_STALE_SECONDS * 1000)
        ? ('offline' as const)
        : n.status,
    lastSeenAt: n.lastSeenAt?.toISOString() ?? null,
    lastError: n.lastError,
    createdAt: n.createdAt.toISOString(),
  };
}

/** Matches frontend `CustomerRouter`, plus management metadata (never the API password). */
export function toRouterDto(r: CpeRow) {
  return {
    id: r.id,
    ispId: r.tenantId,
    customerId: r.customerId,
    vendor: r.vendor,
    model: r.model,
    serial: r.serial,
    adapter: r.adapter,
    managementIp: r.managementIp ?? '',
    ssid: r.ssid,
    status: r.status,
    firmware: r.firmware ?? undefined,
    lastSeenAt: r.lastSeenAt?.toISOString(),
    lastPasswordChangeAt: r.lastPasswordChangeAt?.toISOString(),
    selfServiceSupported: r.adapter !== 'none',
    createdAt: r.createdAt.toISOString(),
  };
}

/** Honest command status for the UI: queued → running/queued_at_device → applied | failed. */
export function toCommandDto(c: CommandRow) {
  const acsQueued = c.status === 'running' && (c.result as { state?: string } | null)?.state === 'queued_at_acs';
  return {
    id: c.id,
    customerId: c.customerId,
    targetType: c.targetType,
    targetId: c.targetId,
    action: c.action,
    status: acsQueued ? ('queued_at_device' as const) : c.status,
    attempts: c.attempts,
    error: c.lastError,
    requestedBy: c.requestedByType,
    requestedById: c.requestedById,
    appliedAt: c.appliedAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export function toServiceAccountDto(s: ServiceAccountRow) {
  return {
    id: s.id,
    customerId: s.customerId,
    nasId: s.nasId,
    type: s.type,
    username: s.username,
    profile: s.profile,
    password: { configured: !!s.passwordEnc },
    status: s.status,
    lastSyncedAt: s.lastSyncedAt?.toISOString() ?? null,
    createdAt: s.createdAt.toISOString(),
  };
}

export interface NasInput {
  name: string;
  host: string;
  port: number;
  useTls: boolean;
  apiUsername: string;
  apiPassword?: string;
}

export interface CpeInput {
  vendor: CpeRow['vendor'];
  model?: string;
  serial?: string;
  adapter: CpeRow['adapter'];
  managementIp?: string | null;
  managementPort?: number | null;
  managementUseTls?: boolean;
  apiUsername?: string | null;
  apiPassword?: string | null;
  acsDeviceId?: string | null;
  wifiInterface?: string | null;
  ssid?: string;
}

@Injectable()
export class NetworkService {
  private readonly logger = new Logger(NetworkService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessQueueService,
    private readonly adapters: RouterAdapterFactory,
    private readonly credentials: CredentialsService,
    private readonly entitlements: EntitlementsService,
    private readonly hub: HubClient,
  ) {}

  // ---------------- NAS ----------------

  async listNas() {
    const rows = await this.db.tx((tx) => tx.select().from(nasDevices).orderBy(nasDevices.name));
    return rows.map(toNasDto);
  }

  async createNas(tenantId: string, input: NasInput & { apiPassword: string }) {
    const [row] = await this.db.tx(async (tx) => {
      await this.entitlements.assertCanAdd(tx, tenantId, 'routers');
      return tx
        .insert(nasDevices)
        .values({ tenantId, name: input.name, host: input.host, port: input.port, useTls: input.useTls, apiUsername: input.apiUsername, apiPasswordEnc: encryptSecret(input.apiPassword, tenantId) })
        .returning();
    });
    return toNasDto(row);
  }

  async updateNas(id: string, input: Partial<NasInput>) {
    const { apiPassword, ...rest } = input;
    const [row] = await this.db.tx(async (tx) => {
      const [existing] = await tx.select({ tenantId: nasDevices.tenantId }).from(nasDevices).where(eq(nasDevices.id, id));
      if (!existing) return [] as (typeof nasDevices.$inferSelect)[];
      return tx
        .update(nasDevices)
        .set({
          ...rest,
          ...(apiPassword ? { apiPasswordEnc: encryptSecret(apiPassword, existing.tenantId) } : {}),
        })
        .where(eq(nasDevices.id, id))
        .returning();
    });
    if (!row) throw notFound('NAS device', 'NAS_NOT_FOUND');
    return toNasDto(row);
  }

  /** What removing a router would affect, for the confirmation dialog. */
  async removalCheck(id: string) {
    return this.db.tx(async (tx) => {
      const [nas] = await tx.select({ id: nasDevices.id, name: nasDevices.name }).from(nasDevices).where(eq(nasDevices.id, id));
      if (!nas) throw notFound('NAS device', 'NAS_NOT_FOUND');
      const [{ logins, customers }] = await tx
        .select({ logins: count(), customers: countDistinct(serviceAccounts.customerId) })
        .from(serviceAccounts)
        .where(eq(serviceAccounts.nasId, id));
      return { id: nas.id, name: nas.name, logins, customers };
    });
  }

  /**
   * Removes a router. Its customers' logins must go somewhere first: either `moveTo` another
   * router (a replaced or merged router), or the ISP deletes them itself.
   */
  async deleteNas(id: string, opts: { moveTo?: string } = {}) {
    if (opts.moveTo === id) throw badRequest('MOVE_TO_SAME', 'Choose a different router to move the customers to');
    const publicKey = await this.db.tx(async (tx) => {
      if (opts.moveTo) {
        const [target] = await tx.select({ id: nasDevices.id }).from(nasDevices).where(eq(nasDevices.id, opts.moveTo));
        if (!target) throw notFound('NAS device', 'MOVE_TO_NOT_FOUND');
        await tx.update(serviceAccounts).set({ nasId: opts.moveTo }).where(eq(serviceAccounts.nasId, id));
      }
      const [{ n }] = await tx.select({ n: count() }).from(serviceAccounts).where(eq(serviceAccounts.nasId, id));
      if (n > 0) throw conflict('NAS_IN_USE', `${n} customer login(s) are on this router. Move them to another router first.`);
      const [row] = await tx.delete(nasDevices).where(eq(nasDevices.id, id)).returning({ publicKey: nasDevices.wgPublicKey });
      if (!row) throw notFound('NAS device', 'NAS_NOT_FOUND');
      return row.publicKey;
    });
    // The router is gone from NetPort either way: a hub that can't be reached must not block this.
    if (publicKey) await this.hub.removePeer({ publicKey, nasId: id }).catch((err: Error) => this.logger.warn({ nasId: id, err: err.message }, 'Router removed, but a hub still has its tunnel key'));
    return { success: true };
  }

  async testNas(id: string) {
    const [nas] = await this.db.tx((tx) => tx.select().from(nasDevices).where(eq(nasDevices.id, id)));
    if (!nas) throw notFound('NAS device', 'NAS_NOT_FOUND');
    try {
      const info = await this.adapters
        .rest(restTargetOf(nas))
        .identity();
      await this.db.tx((tx) => tx.update(nasDevices).set({ status: 'online', lastSeenAt: new Date(), lastError: null }).where(eq(nasDevices.id, id)));
      return { ok: true, message: `Connected to ${info.name}${info.version ? ` (RouterOS ${info.version})` : ''}` };
    } catch (err) {
      const message = err instanceof RouterError ? err.message : 'Connection failed';
      await this.db.tx((tx) => tx.update(nasDevices).set({ status: 'offline', lastError: message }).where(eq(nasDevices.id, id)));
      return { ok: false, message };
    }
  }

  // ---------------- Service accounts ----------------

  async listServiceAccounts(customerId: string) {
    const rows = await this.db.tx((tx) => tx.select().from(serviceAccounts).where(eq(serviceAccounts.customerId, customerId)));
    return rows.map(toServiceAccountDto);
  }

  /**
   * Creates a PPPoE/hotspot login. The password is stored encrypted (RADIUS needs it to verify
   * CHAP/MS-CHAP); when none is given one is generated and returned exactly once.
   */
  async createServiceAccount(
    tenantId: string,
    input: { customerId: string; nasId: string; type: 'pppoe' | 'hotspot'; username?: string; password?: string; profile?: string | null },
  ) {
    return this.db.tx(async (tx) => {
      const [c] = await tx.select({ id: customers.id, status: customers.status }).from(customers).where(eq(customers.id, input.customerId));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const [nas] = await tx.select({ id: nasDevices.id }).from(nasDevices).where(eq(nasDevices.id, input.nasId));
      if (!nas) throw notFound('NAS device', 'NAS_NOT_FOUND');
      // Typed credentials win (imports, custom); otherwise the tenant's policy decides (§24).
      const generated = input.username ? null : await this.credentials.generate(tx, tenantId, { type: input.type, customerId: input.customerId, nasId: input.nasId });
      const username = input.username ?? generated!.username;
      const password = input.password ?? generated?.password ?? (await this.credentials.passwordFor(tx, tenantId, input.type, username));
      try {
        const [row] = await tx
          .insert(serviceAccounts)
          .values({ tenantId, customerId: input.customerId, nasId: input.nasId, type: input.type, username, profile: input.profile ?? null, passwordEnc: encryptSecret(password, tenantId), status: c.status === 'active' ? 'active' : 'suspended' })
          .returning();
        return { ...toServiceAccountDto(row), ...(input.password ? {} : { generatedPassword: password }) };
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('USERNAME_TAKEN', `Username "${username}" is already used in your network`);
        throw err;
      }
    });
  }

  async deleteServiceAccount(id: string) {
    const [row] = await this.db.tx((tx) => tx.delete(serviceAccounts).where(eq(serviceAccounts.id, id)).returning({ id: serviceAccounts.id }));
    if (!row) throw notFound('Service account', 'SERVICE_ACCOUNT_NOT_FOUND');
    return { success: true };
  }

  /**
   * Queue suspend/restore for one PPPoE/hotspot secret (disables the secret and kicks
   * the active session via the access worker / VPN_RELAY_URL).
   */
  async setServiceAccountAccess(tenantId: string, id: string, action: 'suspend' | 'restore', staffId: string) {
    return this.db.tx(async (tx) => {
      const [sa] = await tx.select().from(serviceAccounts).where(eq(serviceAccounts.id, id)).for('update');
      if (!sa) throw notFound('Service account', 'SERVICE_ACCOUNT_NOT_FOUND');
      const commandId = await this.access.queueCommand(tx, {
        tenantId,
        customerId: sa.customerId,
        targetType: 'service_account',
        targetId: sa.id,
        action,
        idempotencyKey: `${action}:sa:${sa.id}:${staffId}:${Math.floor(Date.now() / 60_000)}`,
        requestedByType: 'staff',
        requestedById: staffId,
      });
      // Optimistic local status; worker confirms after MikroTik apply.
      await tx
        .update(serviceAccounts)
        .set({ status: action === 'restore' ? 'active' : 'suspended' })
        .where(eq(serviceAccounts.id, sa.id));
      const [cmd] = await tx.select().from(accessCommands).where(eq(accessCommands.id, commandId));
      const [updated] = await tx.select().from(serviceAccounts).where(eq(serviceAccounts.id, sa.id));
      return { serviceAccount: toServiceAccountDto(updated), command: toCommandDto(cmd) };
    });
  }

  // ---------------- CPE routers ----------------

  async routerFor(customerId: string): Promise<CpeRow | null> {
    const [r] = await this.db.tx((tx) => tx.select().from(routerCpes).where(eq(routerCpes.customerId, customerId)));
    return r ?? null;
  }

  async listRouters(q: { page: number; limit: number; status?: CpeRow['status']; search?: string }) {
    return this.db.tx(async (tx) => {
      const term = q.search?.trim() ? `%${q.search.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
      const where = and(
        q.status ? eq(routerCpes.status, q.status) : undefined,
        term ? sql`(${customers.fullName} ilike ${term} or ${customers.accountNumber} ilike ${term} or ${routerCpes.serial} ilike ${term} or ${routerCpes.model} ilike ${term})` : undefined,
      );
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(routerCpes).innerJoin(customers, eq(customers.id, routerCpes.customerId)).where(where);
      const rows = await tx
        .select({ r: routerCpes, customerName: customers.fullName, accountNumber: customers.accountNumber })
        .from(routerCpes)
        .innerJoin(customers, eq(customers.id, routerCpes.customerId))
        .where(where)
        .orderBy(desc(routerCpes.updatedAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      const counts = await tx.select({ status: routerCpes.status, n: sql<number>`count(*)::int` }).from(routerCpes).groupBy(routerCpes.status);
      return {
        ...paged(rows.map((x) => ({ ...toRouterDto(x.r), customerName: x.customerName, accountNumber: x.accountNumber })), total, q),
        summary: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      };
    });
  }

  async upsertRouter(tenantId: string, customerId: string, input: CpeInput) {
    const { apiPassword, ...rest } = input;
    return this.db.tx(async (tx) => {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const values = { ...rest, ...(apiPassword ? { apiPasswordEnc: encryptSecret(apiPassword, tenantId) } : {}) };
      const [row] = await tx
        .insert(routerCpes)
        .values({ tenantId, customerId, ...values })
        .onConflictDoUpdate({ target: [routerCpes.tenantId, routerCpes.customerId], set: values })
        .returning();
      return toRouterDto(row);
    });
  }

  async deleteRouter(customerId: string) {
    await this.db.tx((tx) => tx.delete(routerCpes).where(eq(routerCpes.customerId, customerId)));
    return { success: true };
  }

  // ---------------- Commands ----------------

  async listCommands(q: { page: number; limit: number; customerId?: string; status?: CommandRow['status'] }) {
    return this.db.tx(async (tx) => {
      const conds = [q.customerId ? eq(accessCommands.customerId, q.customerId) : undefined, q.status ? eq(accessCommands.status, q.status) : undefined].filter(Boolean);
      const where = conds.length ? and(...conds) : undefined;
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(accessCommands).where(where);
      const rows = await tx.select().from(accessCommands).where(where).orderBy(desc(accessCommands.createdAt)).limit(q.limit).offset(offsetOf(q));
      return paged(rows.map(toCommandDto), total, q);
    });
  }

  async getCommand(id: string, customerId?: string) {
    const [c] = await this.db.tx((tx) =>
      tx.select().from(accessCommands).where(customerId ? and(eq(accessCommands.id, id), eq(accessCommands.customerId, customerId)) : eq(accessCommands.id, id)),
    );
    if (!c) throw notFound('Command', 'COMMAND_NOT_FOUND');
    return toCommandDto(c);
  }

  /** Queues a Wi-Fi passphrase change. Limited to 3 per router per hour (any requester). */
  async changeWifiPassword(
    tenantId: string,
    customerId: string,
    password: string,
    by: { type: 'staff' | 'subscriber'; id: string },
    idempotencyKey: string,
  ) {
    return this.db.tx(async (tx) => {
      const [cpe] = await tx.select().from(routerCpes).where(eq(routerCpes.customerId, customerId)).for('update');
      if (!cpe) throw notFound('Router', 'ROUTER_NOT_FOUND');
      if (cpe.adapter === 'none') throw conflict('ROUTER_NOT_MANAGED', 'This router does not support remote Wi-Fi changes. Contact support.');
      const [{ recent }] = await tx
        .select({ recent: sql<number>`count(*)::int` })
        .from(accessCommands)
        .where(
          and(
            eq(accessCommands.targetType, 'router_cpe'),
            eq(accessCommands.targetId, cpe.id),
            eq(accessCommands.action, 'set_wifi_password'),
            ne(accessCommands.status, 'skipped'),
            gte(accessCommands.createdAt, new Date(Date.now() - 3_600_000)),
          ),
        );
      if (recent >= WIFI_CHANGES_PER_HOUR) {
        throw tooMany(`Wi-Fi password can be changed at most ${WIFI_CHANGES_PER_HOUR} times per hour`, 3600);
      }
      const id = await this.access.queueCommand(tx, {
        tenantId,
        customerId,
        targetType: 'router_cpe',
        targetId: cpe.id,
        action: 'set_wifi_password',
        payload: { password },
        idempotencyKey: `wifi:${cpe.id}:${by.type}:${by.id}:${idempotencyKey}`,
        requestedByType: by.type,
        requestedById: by.id,
      });
      const [c] = await tx.select().from(accessCommands).where(eq(accessCommands.id, id));
      return toCommandDto(c);
    });
  }

  async reboot(tenantId: string, customerId: string, actor: { type: 'staff' | 'subscriber'; id: string }) {
    return this.db.tx(async (tx) => {
      const [cpe] = await tx.select().from(routerCpes).where(eq(routerCpes.customerId, customerId));
      if (!cpe) throw notFound('Router', 'ROUTER_NOT_FOUND');
      if (cpe.adapter === 'none') throw conflict('ROUTER_NOT_MANAGED', 'This router does not support remote management');
      const id = await this.access.queueCommand(tx, {
        tenantId,
        customerId,
        targetType: 'router_cpe',
        targetId: cpe.id,
        action: 'reboot',
        idempotencyKey: `reboot:${cpe.id}:${Math.floor(Date.now() / 60_000)}`,
        requestedByType: actor.type,
        requestedById: actor.id,
      });
      const [c] = await tx.select().from(accessCommands).where(eq(accessCommands.id, id));
      return toCommandDto(c);
    });
  }
}
