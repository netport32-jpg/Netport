import { EntitlementsService } from '../entitlements/entitlements.service';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { QUEUES, QueueService } from '../queues/queue.service';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  nasDevices,
  plans,
  routerCredentials,
  routerHeartbeats,
  routerOnboardingTokens,
  serviceAccounts,
  sites,
  subscriberDevices,
  subscriptions,
  tenantCollectionAccounts,
  type NasMode, type NasRole, type RouterFacts,
} from '../database/schema';
import { decryptSecret, encryptSecret, hashToken, randomAlnum, randomToken } from '../common/crypto';
import { AppError, badRequest, notFound, unauthorized, unprocessable } from '../common/errors';
import { rateLimit } from '../radius/radius-policy';
import { generateGraceList, type GraceEntry } from './grace';
import { HubClient } from './hub.client';
import { checkNetworkConfig, defaultNetworkConfig, nasNetworkConfigSchema, type ConfigIssue, type NasNetworkConfig } from './network-config';
import { RouterIdentityService } from '../radius/router-identity.service';
import { RouterKeysService } from './router-keys.service';
import { generateKeyChangeScript, generateOnboardingScript, generateRemovalScript, SCRIPT_VERSION } from './script-generator';

export interface CreateRouterInput {
  name: string;
  siteId?: string | null;
  role: NasRole;
  mode: NasMode;
  networkConfig?: unknown;
  collectionAccountId?: string | null;
  expectedSubscribers?: number;
}

export interface RegisterInput {
  publicKey: string;
  version?: string;
  board?: string;
  serial?: string;
  scriptVersion?: number;
}

export interface HeartbeatInput {
  uptime?: string;
  cpu?: number;
  freeMemory?: number;
  version?: string;
  pppoe?: number;
  hotspot?: number;
  wan?: { name: string; up: boolean; rttMs?: number | null }[];
  arch?: string;
  freeHdd?: number;
  totalHdd?: number;
  firmware?: string;
  firmwareUpgrade?: string;
  channel?: string;
  script?: number;
}

/** Update-centre facts from a heartbeat; absent fields keep their last value. */
function factsFrom(input: HeartbeatInput, clamp: (v: unknown, max: number) => number | null): RouterFacts {
  const str = (v: string | undefined, max: number) => (v && v.trim() ? v.trim().slice(0, max) : undefined);
  const facts: RouterFacts = {
    architecture: str(input.arch, 32),
    freeHddBytes: clamp(input.freeHdd, Number.MAX_SAFE_INTEGER) ?? undefined,
    totalHddBytes: clamp(input.totalHdd, Number.MAX_SAFE_INTEGER) ?? undefined,
    firmwareCurrent: str(input.firmware, 32),
    firmwareUpgrade: str(input.firmwareUpgrade, 32),
    updateChannel: str(input.channel, 20),
    scriptVersion: clamp(input.script, 1000) ?? undefined,
  };
  return Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined));
}

/** Shown on the router page until `syncHubs` gets through. */
const HUB_PENDING = 'Hub did not accept the tunnel yet; retrying';
/** More than any one router serves; keeps the file small enough for its flash. */
const GRACE_MAX = 5_000;

const gone = (message: string) => new AppError(HttpStatus.GONE, 'ONBOARDING_TOKEN_INVALID', message);
const WG_KEY = /^[A-Za-z0-9+/]{42,43}=?$/;
/** Samples closer together than this are ignored (a re-run script or a burst cannot flood the table). */
const HEARTBEAT_MIN_INTERVAL_MS = 20_000;
/** A heartbeat after this long a gap means the router was away: reconcile what changed meanwhile. */
const RECONNECT_GAP_MS = 10 * 60_000;

/** RouterOS uptime: "1w2d03:04:05", "2d03:04:05", "03:04:05", or v7 "1w2d3h4m5s". */
export function parseRouterUptime(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim();
  const units: Record<string, number> = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };
  let total = 0;
  let rest = s;
  const clock = /(\d+):(\d{2}):(\d{2})$/.exec(s);
  if (clock) {
    total += Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    rest = s.slice(0, clock.index);
  }
  const re = /(\d+)([wdhms])/g;
  let m: RegExpExecArray | null;
  let matched = rest.length === 0;
  while ((m = re.exec(rest))) {
    total += Number(m[1]) * units[m[2]];
    matched = true;
  }
  return matched ? total : null;
}

/**
 * "Paste one line" router onboarding (MASTER_PLAN §4.3–4.4): creates the router record,
 * issues a short-lived one-time script URL, accepts the router's registration (tunnel key)
 * and its heartbeats. Public endpoints authenticate with tokens only ever stored hashed.
 */
@Injectable()
export class RouterOnboardingService {
  private readonly logger = new Logger(RouterOnboardingService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly hub: HubClient,
    private readonly queue: QueueService,
    private readonly entitlements: EntitlementsService,
    private readonly keys: RouterKeysService,
    private readonly identity: RouterIdentityService,
  ) {}

  get available() {
    return env.ROUTER_HUBS.length > 0;
  }

  /** Validates a network design for a role without saving anything. */
  checkConfig(role: NasRole, raw: unknown, expectedSubscribers?: number): { config: NasNetworkConfig; issues: ConfigIssue[] } {
    const parsed = nasNetworkConfigSchema.safeParse(raw ?? defaultNetworkConfig(role));
    if (!parsed.success) {
      return {
        config: defaultNetworkConfig(role),
        issues: parsed.error.issues.map((i) => ({ level: 'error' as const, field: i.path.join('.'), message: i.message })),
      };
    }
    const issues = checkNetworkConfig(parsed.data, {
      role,
      expectedSubscribers,
      reserved: [{ label: 'the NetPort tunnel range', cidr: env.ROUTER_TUNNEL_CIDR }],
    });
    return { config: parsed.data, issues };
  }

  async createRouter(tenantId: string, staffId: string, input: CreateRouterInput) {
    if (!this.available) {
      throw unprocessable('ONBOARDING_UNAVAILABLE', 'Router onboarding is not set up on this NetPort server yet (no hubs configured).');
    }
    const { config, issues } = this.checkConfig(input.role, input.networkConfig, input.expectedSubscribers);
    const errors = issues.filter((i) => i.level === 'error');
    if (errors.length) throw unprocessable('NETWORK_CONFIG_INVALID', errors[0].message, { issues });

    if (input.role === 'hotspot' || input.role === 'both') await this.entitlements.assertFeature(tenantId, 'hotspot');
    return this.db.tx(async (tx) => {
      await this.entitlements.assertCanAdd(tx, tenantId, 'routers');
      if (input.siteId) {
        const [site] = await tx.select({ id: sites.id }).from(sites).where(eq(sites.id, input.siteId));
        if (!site) throw notFound('Site', 'SITE_NOT_FOUND');
      }
      if (input.collectionAccountId) {
        const [acc] = await tx.select({ id: tenantCollectionAccounts.id }).from(tenantCollectionAccounts).where(eq(tenantCollectionAccounts.id, input.collectionAccountId));
        if (!acc) throw notFound('Payment account', 'COLLECTION_ACCOUNT_NOT_FOUND');
      }
      const tunnelIp = await this.keys.allocateTunnelIp(tx);
      const [nas] = await tx
        .insert(nasDevices)
        .values({
          tenantId,
          siteId: input.siteId ?? null,
          name: input.name,
          role: input.role,
          mode: input.mode,
          onboarding: 'pending',
          networkConfig: config,
          tunnelIp,
          host: tunnelIp,
          port: 80,
          useTls: false, // REST rides inside the WireGuard tunnel
          apiUsername: 'np-api',
          apiPasswordEnc: encryptSecret(randomAlnum(32), tenantId),
          radiusSecretEnc: input.mode === 'radius' ? encryptSecret(randomAlnum(32), tenantId) : null,
          collectionAccountId: input.collectionAccountId ?? null,
        })
        .returning();
      const token = await this.issueToken(tx, tenantId, nas.id, staffId);
      return { nas, ...token, warnings: issues.filter((i) => i.level === 'warning') };
    });
  }

  /** New one-time script URL; earlier unused tokens for this router stop working. */
  async reissueToken(tenantId: string, nasId: string, staffId: string) {
    return this.db.tx(async (tx) => {
      const [nas] = await tx.select({ id: nasDevices.id, tunnelIp: nasDevices.tunnelIp }).from(nasDevices).where(eq(nasDevices.id, nasId));
      if (!nas) throw notFound('Router', 'NAS_NOT_FOUND');
      if (!nas.tunnelIp) throw badRequest('NOT_ONBOARDABLE', 'This router was added manually; add it again with the setup wizard to use the one-line script.');
      return this.issueToken(tx, tenantId, nasId, staffId);
    });
  }

  /** New keys for a router that works: a second set beside the first, and the one-time link that moves the router to it. */
  async changeKeys(tenantId: string, nasId: string, staffId: string) {
    return this.db.tx(async (tx) => {
      const [nas] = await tx.select().from(nasDevices).where(eq(nasDevices.id, nasId)).for('update');
      if (!nas) throw notFound('Router', 'NAS_NOT_FOUND');
      const credentialId = await this.keys.prepareNewSet(tx, nas, staffId);
      return this.issueToken(tx, tenantId, nasId, staffId, credentialId);
    });
  }

  private async issueToken(tx: Tx, tenantId: string, nasId: string, staffId: string, credentialId: string | null = null) {
    await tx
      .update(routerOnboardingTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(routerOnboardingTokens.nasId, nasId), isNull(routerOnboardingTokens.usedAt)));
    // 128 bits, URL-safe, short enough to read over the phone in groups.
    const token = randomToken(16);
    const expiresAt = new Date(Date.now() + env.ROUTER_ONBOARDING_TTL_MINUTES * 60_000);
    await tx.insert(routerOnboardingTokens).values({ tenantId, nasId, tokenHash: hashToken(token), expiresAt, createdById: staffId, credentialId });
    const url = `${env.API_PUBLIC_URL.replace(/\/$/, '')}/r/${token}.rsc`;
    return { command: `/tool fetch url="${url}" dst-path=np.rsc; :delay 1s; /import np.rsc; /file remove np.rsc`, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Public: serves the script for a valid token exactly once. The long-lived agent token is
   * minted here, so the only plaintext copy is the script delivered to the router.
   */
  async renderScript(token: string): Promise<string> {
    const found = await this.db.asSystem(async (tx) => {
      const [t] = await tx.select().from(routerOnboardingTokens).where(eq(routerOnboardingTokens.tokenHash, hashToken(token))).for('update');
      if (!t || t.usedAt || t.fetchedAt || t.expiresAt < new Date()) return null;
      await tx.update(routerOnboardingTokens).set({ fetchedAt: new Date() }).where(eq(routerOnboardingTokens.id, t.id));
      return t;
    });
    if (!found) throw gone('This setup link has expired or was already used. Generate a new one in NetPort.');

    const agentToken = randomToken(32);
    if (found.credentialId) return this.renderKeyChange(found.tenantId, found.nasId, found.credentialId, token, agentToken);
    const nas = await this.db.withTenant(found.tenantId, async (tx) => {
      const [row] = await tx.update(nasDevices).set({ agentTokenHash: hashToken(agentToken) }).where(eq(nasDevices.id, found.nasId)).returning();
      return row;
    });
    if (!nas?.tunnelIp || !nas.networkConfig) throw gone('This router can no longer be set up from this link.');

    return generateOnboardingScript({
      nas: { id: nas.id, name: nas.name, role: nas.role, mode: nas.mode, config: nas.networkConfig },
      tunnel: { ip: nas.tunnelIp, cidr: env.ROUTER_TUNNEL_CIDR },
      hubs: env.ROUTER_HUBS,
      apiUser: { username: nas.apiUsername, password: decryptSecret(nas.apiPasswordEnc, nas.tenantId) },
      radiusSecret: nas.radiusSecretEnc ? decryptSecret(nas.radiusSecretEnc, nas.tenantId) : '',
      onboardingToken: token,
      agentToken,
      apiBase: env.API_PUBLIC_URL.replace(/\/$/, ''),
      portalBase: (env.PORTAL_PUBLIC_URL ?? env.PUBLIC_APP_URL).replace(/\/$/, ''),
      newKey: nas.needsNewKey,
    });
  }

  private async renderKeyChange(tenantId: string, nasId: string, credentialId: string, token: string, agentToken: string): Promise<string> {
    const row = await this.db.withTenant(tenantId, async (tx) => {
      const [set] = await tx
        .update(routerCredentials)
        .set({ agentTokenHash: hashToken(agentToken) })
        .where(and(eq(routerCredentials.id, credentialId), eq(routerCredentials.status, 'waiting')))
        .returning();
      const [nas] = await tx.select().from(nasDevices).where(eq(nasDevices.id, nasId));
      return set && nas ? { set, nas } : null;
    });
    if (!row?.set.tunnelIp || !row.nas.tunnelIp) throw gone('This key change was cancelled. Start it again in NetPort.');
    return generateKeyChangeScript({
      name: row.nas.name,
      tunnel: { ip: row.set.tunnelIp, cidr: env.ROUTER_TUNNEL_CIDR },
      hubs: env.ROUTER_HUBS,
      radiusSecret: row.set.radiusSecretEnc ? decryptSecret(row.set.radiusSecretEnc, tenantId) : null,
      onboardingToken: token,
      agentToken,
      apiBase: env.API_PUBLIC_URL.replace(/\/$/, ''),
    });
  }

  /** Public: the router reports its tunnel key; the hub starts accepting it. */
  async register(token: string, input: RegisterInput) {
    if (!WG_KEY.test(input.publicKey)) throw badRequest('INVALID_PUBLIC_KEY', 'Not a WireGuard public key');
    const t = await this.db.asSystem(async (tx) => {
      const [row] = await tx.select().from(routerOnboardingTokens).where(eq(routerOnboardingTokens.tokenHash, hashToken(token))).for('update');
      if (!row || row.usedAt || !row.fetchedAt || row.expiresAt < new Date()) return null;
      await tx.update(routerOnboardingTokens).set({ usedAt: new Date() }).where(eq(routerOnboardingTokens.id, row.id));
      return row;
    });
    if (!t) throw gone('This setup link has expired or was already used.');

    const { nas, peer } = await this.keys.register(t, input.publicKey, {
      routerOsVersion: input.version?.slice(0, 40) ?? null,
      boardName: input.board?.slice(0, 80) ?? null,
      serialNumber: input.serial?.slice(0, 40) || null,
    });
    // Null: a changed key that a hub must first see connecting; the router's present key stays in use.
    if (!peer) return { ok: true, scriptVersion: SCRIPT_VERSION };
    try {
      await this.hub.addPeer({ tenantId: nas.tenantId, nasId: nas.id, ...peer });
    } catch (err) {
      // Registration is recorded; `syncHubs` pushes the peer again within minutes.
      this.logger.error({ nasId: nas.id, err: (err as Error).message }, 'Hub peer registration failed');
      await this.db.withTenant(nas.tenantId, (tx) => tx.update(nasDevices).set({ lastError: HUB_PENDING }).where(eq(nasDevices.id, nas.id)));
    }
    return { ok: true, scriptVersion: SCRIPT_VERSION };
  }

  /** By the token of the set in use, or of one being introduced or phased out during a key change. */
  private byAgentToken(hash: string) {
    const fields = {
      id: nasDevices.id,
      tenantId: nasDevices.tenantId,
      last: nasDevices.lastHeartbeatAt,
      onboarding: nasDevices.onboarding,
      mode: nasDevices.mode,
      changing: sql<boolean>`exists (select 1 from ${routerCredentials} c where c.nas_id = nas_devices.id and c.status = 'pending')`,
    };
    return this.db.asSystem(async (tx) => {
      const [row] = await tx.select(fields).from(nasDevices).where(and(eq(nasDevices.agentTokenHash, hash), isNull(nasDevices.blockedAt)));
      if (row) return row;
      const [set] = await tx
        .select(fields)
        .from(routerCredentials)
        .innerJoin(nasDevices, eq(nasDevices.id, routerCredentials.nasId))
        .where(and(eq(routerCredentials.agentTokenHash, hash), inArray(routerCredentials.status, ['pending', 'retiring']), isNull(nasDevices.blockedAt)));
      return set;
    });
  }

  /** Public: authenticated by the per-router agent token. Cheap: one indexed lookup + one insert. */
  async heartbeat(agentToken: string, input: HeartbeatInput) {
    const hash = hashToken(agentToken);
    const nas = await this.byAgentToken(hash);
    if (!nas) throw unauthorized('Unknown router');
    // A router that just moved to a new key must not wait for the next hub report.
    if (nas.changing) await this.keys.checkProof(nas.id).catch((err: Error) => this.logger.warn({ nasId: nas.id, err: err.message }, 'Could not check the new key yet'));
    const now = new Date();
    if (nas.last && now.getTime() - nas.last.getTime() < HEARTBEAT_MIN_INTERVAL_MS) return { ok: true, throttled: true };

    const clampInt = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : null);
    await this.db.withTenant(nas.tenantId, async (tx) => {
      await tx.insert(routerHeartbeats).values({
        tenantId: nas.tenantId,
        nasId: nas.id,
        receivedAt: now,
        uptimeSeconds: parseRouterUptime(input.uptime),
        cpuLoad: clampInt(input.cpu, 100),
        freeMemoryBytes: clampInt(input.freeMemory, Number.MAX_SAFE_INTEGER),
        version: input.version?.slice(0, 40) ?? null,
        activePppoe: clampInt(input.pppoe, 1_000_000),
        activeHotspot: clampInt(input.hotspot, 1_000_000),
        wan: Array.isArray(input.wan) ? input.wan.slice(0, 8) : null,
      });
      await tx
        .update(nasDevices)
        .set({
          lastHeartbeatAt: now,
          lastSeenAt: now,
          status: 'online',
          ...(input.version ? { routerOsVersion: input.version.slice(0, 40) } : {}),
          facts: sql`${nasDevices.facts} || ${JSON.stringify(factsFrom(input, clampInt))}::jsonb`,
          ...(nas.onboarding === 'registered' ? { onboarding: 'adopted' as const } : {}),
        })
        .where(eq(nasDevices.id, nas.id));
    });
    if (nas.mode === 'api' && nas.last && now.getTime() - nas.last.getTime() > RECONNECT_GAP_MS) {
      await this.queue.add(QUEUES.access, 'reconcile-nas', { tenantId: nas.tenantId, nasId: nas.id }, { jobId: `reconcile-${nas.id}-${Math.floor(now.getTime() / RECONNECT_GAP_MS)}` });
    }
    return { ok: true };
  }

  /** Every few minutes: each hub gets the whole router list, so one that was down (or is new) catches up. */
  async syncHubs(): Promise<{ routers: number; hubs: number }> {
    const done = await this.keys.sync();
    await this.identity.remindWatchOnly();
    if (done.hubs) await this.db.asSystem((tx) => tx.update(nasDevices).set({ lastError: null }).where(eq(nasDevices.lastError, HUB_PENDING)));
    return done;
  }

  /**
   * Public (agent token): paid-up customers of this router, as RouterOS commands it imports only
   * when no hub answers. Packages with fixed hours are left out: the router could not enforce them.
   */
  async graceList(agentToken: string): Promise<string> {
    const known = await this.byAgentToken(hashToken(agentToken));
    if (!known) throw unauthorized('Unknown router');
    const [nas] = await this.db.asSystem((tx) => tx.select().from(nasDevices).where(eq(nasDevices.id, known.id)));
    if (nas.mode !== 'radius') throw badRequest('NOT_RADIUS', 'This router already keeps its customers locally');
    const now = new Date();
    return this.db.withTenant(nas.tenantId, async (tx) => {
      const paidUp = and(
        isNull(customers.deletedAt),
        ne(customers.status, 'suspended'),
        ne(serviceAccounts.status, 'suspended'),
        eq(subscriptions.status, 'active'),
        gt(subscriptions.expiresAt, now),
        isNull(plans.timeWindow),
      );
      const people = await tx
        .select({ sa: serviceAccounts, plan: plans })
        .from(serviceAccounts)
        .innerJoin(customers, eq(customers.id, serviceAccounts.customerId))
        .innerJoin(subscriptions, eq(subscriptions.customerId, serviceAccounts.customerId))
        .innerJoin(plans, eq(plans.id, subscriptions.planId))
        .where(and(eq(serviceAccounts.nasId, nas.id), eq(serviceAccounts.type, 'pppoe'), isNotNull(serviceAccounts.passwordEnc), paidUp))
        .orderBy(asc(serviceAccounts.username))
        .limit(GRACE_MAX);
      const devices = await tx
        .select({ mac: subscriberDevices.mac, plan: plans })
        .from(subscriberDevices)
        .innerJoin(serviceAccounts, eq(serviceAccounts.id, subscriberDevices.serviceAccountId))
        .innerJoin(customers, eq(customers.id, serviceAccounts.customerId))
        .innerJoin(subscriptions, eq(subscriptions.customerId, serviceAccounts.customerId))
        .innerJoin(plans, eq(plans.id, subscriptions.planId))
        .where(and(or(eq(subscriberDevices.lastNasId, nas.id), eq(serviceAccounts.nasId, nas.id)), paidUp))
        .orderBy(desc(subscriberDevices.lastSeenAt))
        .limit(GRACE_MAX);
      const speed = (p: typeof plans.$inferSelect) => rateLimit(p.speedMbps, p.uploadMbps ?? p.speedMbps, p.burst);
      const runs = (kind: 'pppoe' | 'hotspot') => nas.role === kind || nas.role === 'both';
      const entries: GraceEntry[] = [
        ...(runs('pppoe') ? people.map((r) => ({ kind: 'pppoe' as const, name: r.sa.username, password: decryptSecret(r.sa.passwordEnc!, nas.tenantId), rateLimit: speed(r.plan), framedIp: r.sa.framedIp })) : []),
        ...(runs('hotspot') ? devices.map((r) => ({ kind: 'hotspot' as const, name: r.mac, password: r.mac, rateLimit: speed(r.plan) })) : []),
      ].slice(0, GRACE_MAX);
      await tx
        .update(nasDevices)
        .set({ facts: sql`${nasDevices.facts} || ${JSON.stringify({ graceAt: now.toISOString(), graceCount: entries.length })}::jsonb` })
        .where(eq(nasDevices.id, nas.id));
      return generateGraceList(entries, nas.networkConfig, now);
    });
  }

  /** Live checklist for the wizard. */
  async status(nasId: string) {
    return this.db.tx(async (tx) => {
      const [nas] = await tx.select().from(nasDevices).where(eq(nasDevices.id, nasId));
      if (!nas) throw notFound('Router', 'NAS_NOT_FOUND');
      const [token] = await tx
        .select()
        .from(routerOnboardingTokens)
        .where(eq(routerOnboardingTokens.nasId, nasId))
        .orderBy(desc(routerOnboardingTokens.createdAt))
        .limit(1);
      const [beat] = await tx
        .select()
        .from(routerHeartbeats)
        .where(eq(routerHeartbeats.nasId, nasId))
        .orderBy(desc(routerHeartbeats.receivedAt))
        .limit(1);
      const fresh = !!nas.lastHeartbeatAt && Date.now() - nas.lastHeartbeatAt.getTime() < env.ROUTER_HEARTBEAT_STALE_SECONDS * 1000;
      return {
        nasId,
        onboarding: nas.onboarding,
        tokenExpiresAt: token?.expiresAt.toISOString() ?? null,
        checks: [
          { key: 'script', label: 'Router downloaded the setup script', done: !!token?.fetchedAt },
          { key: 'registered', label: 'Secure tunnel key received', done: !!nas.wgPublicKey },
          { key: 'heartbeat', label: 'Router is reporting in', done: fresh },
        ],
        router: {
          version: nas.routerOsVersion,
          board: nas.boardName,
          serial: nas.serialNumber,
          tunnelIp: nas.tunnelIp,
          lastHeartbeatAt: nas.lastHeartbeatAt?.toISOString() ?? null,
          online: fresh,
        },
        lastSample: beat
          ? {
              at: beat.receivedAt.toISOString(),
              cpuLoad: beat.cpuLoad,
              uptimeSeconds: beat.uptimeSeconds,
              activePppoe: beat.activePppoe,
              activeHotspot: beat.activeHotspot,
            }
          : null,
        lastError: nas.lastError,
        /** Customers the router can let in by itself if NetPort can't be reached. */
        survival: nas.mode === 'radius' && nas.facts.graceAt ? { at: nas.facts.graceAt, customers: nas.facts.graceCount ?? 0 } : null,
      };
    });
  }

  removalScript() {
    return generateRemovalScript();
  }

  /** Retention: drops raw heartbeat samples older than the configured window. */
  async pruneHeartbeats(): Promise<number> {
    const cutoff = new Date(Date.now() - env.ROUTER_HEARTBEAT_RETENTION_DAYS * 86_400_000);
    const res = await this.db.asMaintenance((tx) => tx.delete(routerHeartbeats).where(lt(routerHeartbeats.receivedAt, cutoff)).returning({ id: routerHeartbeats.id }));
    return res.length;
  }
}
