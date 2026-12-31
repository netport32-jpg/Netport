import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { AlertsService } from '../alerts/alerts.service';
import { encryptSecret, randomAlnum } from '../common/crypto';
import { AppError, badRequest, isUniqueViolation, notFound, unprocessable } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { nasDevices, routerCredentials, routerHubs, routerOnboardingTokens, type HubKey } from '../database/schema';
import { HubClient, type HubReport, type HubSyncResult } from './hub.client';
import { hubName, hubUrls } from './hub-routes';
import { formatIpv4, parseCidr } from './network-config';

/** The old set still works this long after a router moved to its new keys. */
const RETIRE_MS = 24 * 3_600_000;
/** A new set that no hub saw connecting is given up after this; the router stays on the old one. */
const PROVE_MS = 30 * 60_000;
const UNUSED_SET_MS = 24 * 3_600_000;
/** Cancelled keys are repeated to every hub this long, for one that was off. */
const REPEAT_CANCELLED_MS = 90 * 86_400_000;
const KEEP_REMOVED_MS = 30 * 86_400_000;
const CANCEL_LATE_MS = 10 * 60_000;

const KEY_TAKEN = 'This tunnel key was cancelled or belongs to another router. Create a new setup link: it makes a new key.';

type NasRow = typeof nasDevices.$inferSelect;

/**
 * The life of a router's credentials: a tunnel key belongs to one router across all ISPs, a key change
 * counts only after a hub saw the router connect with the new key, and a cancelled key never works again.
 */
@Injectable()
export class RouterKeysService {
  private readonly logger = new Logger(RouterKeysService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly hub: HubClient,
    private readonly alerts: AlertsService,
  ) {}

  /** Next free /32 in the shared tunnel range (global sequence: hubs route by tunnel IP across tenants). */
  async allocateTunnelIp(tx: Tx): Promise<string> {
    const t = parseCidr(env.ROUTER_TUNNEL_CIDR);
    if (!t) throw new Error('ROUTER_TUNNEL_CIDR is invalid');
    const reservedForHubs = 10;
    const [{ n }] = (await tx.execute(sql`select nextval('router_tunnel_seq')::int as n`)).rows as { n: number }[];
    const offset = reservedForHubs + n;
    if (offset >= 2 ** (32 - t.prefix) - 1) throw new Error('Router tunnel address space exhausted: widen ROUTER_TUNNEL_CIDR');
    return formatIpv4(t.network + offset);
  }

  // ---------------------------------------------------------------- registering a key

  /**
   * A router sent its public key with a one-time setup link. Returns the peer the hubs should get now,
   * or null when the key first has to be proven (the router's present key keeps working meanwhile).
   */
  async register(link: { tenantId: string; nasId: string; credentialId: string | null }, publicKey: string, facts: Partial<NasRow>): Promise<{ nas: NasRow; peer: { publicKey: string; tunnelIp: string } | null }> {
    try {
      const nas = await this.db.withTenant(link.tenantId, async (tx) => {
        const [row] = await tx.select().from(nasDevices).where(eq(nasDevices.id, link.nasId)).for('update');
        return row;
      });
      if (!nas?.tunnelIp) throw new AppError(410, 'ONBOARDING_TOKEN_INVALID', 'Router record no longer exists.');
      const owner = await this.ownerOf(publicKey);
      if (owner && (owner.nasId !== nas.id || owner.status === 'cancelled' || owner.status === 'retiring')) await this.refuseKey(nas, owner.nasId);

      if (link.credentialId) return await this.registerNewSet(link.credentialId, nas, publicKey, facts);
      if (owner?.status === 'pending') return { nas, peer: null };
      const change = !owner && !!nas.wgPublicKey && nas.wgPublicKey !== publicKey;
      // A hub that can't check a key yet: the setup link is the only proof there is, as before.
      const mustProve = change && this.hub.enabled && (await this.hub.probe(publicKey).catch(() => true));
      // As the system: ending a key can hand it to another ISP's router that shares it.
      const row = await this.db.asSystem(async (tx) => {
        if (!owner) {
          if (change) await this.clearNext(tx, nas.id);
          if (change && !mustProve) await this.endActive(tx, nas.id, 'replaced');
          await tx.insert(routerCredentials).values({ tenantId: nas.tenantId, nasId: nas.id, status: mustProve ? 'pending' : 'active', publicKey, tunnelIp: mustProve ? null : nas.tunnelIp, registeredAt: new Date() });
        }
        const [r] = await tx
          .update(nasDevices)
          .set({ ...facts, onboarding: 'registered', lastError: null, ...(mustProve ? {} : { wgPublicKey: publicKey, blockedAt: null, needsNewKey: false }) })
          .where(eq(nasDevices.id, nas.id))
          .returning();
        return r;
      });
      return { nas: row, peer: mustProve ? null : { publicKey, tunnelIp: nas.tunnelIp } };
    } catch (err) {
      // Two routers sent the same key at the same moment: the database lets one through.
      if (isUniqueViolation(err)) {
        const [nas] = await this.db.withTenant(link.tenantId, (tx) => tx.select().from(nasDevices).where(eq(nasDevices.id, link.nasId)));
        await this.refuseKey(nas, null);
      }
      throw err;
    }
  }

  private async registerNewSet(credentialId: string, nas: NasRow, publicKey: string, facts: Partial<NasRow>) {
    const [set] = await this.db.withTenant(nas.tenantId, async (tx) => {
      await tx.update(nasDevices).set({ ...facts, lastError: null }).where(eq(nasDevices.id, nas.id));
      return tx
        .update(routerCredentials)
        .set({ publicKey, status: 'pending', registeredAt: new Date() })
        .where(and(eq(routerCredentials.id, credentialId), eq(routerCredentials.nasId, nas.id), eq(routerCredentials.status, 'waiting')))
        .returning();
    });
    if (!set?.tunnelIp) throw new AppError(410, 'ONBOARDING_TOKEN_INVALID', 'This key change was cancelled. Start it again in NetPort.');
    return { nas, peer: { publicKey, tunnelIp: set.tunnelIp } };
  }

  /** Any ISP's: a key is unique on the whole platform. */
  private async ownerOf(publicKey: string) {
    const [row] = await this.db.asSystem((tx) => tx.select({ nasId: routerCredentials.nasId, status: routerCredentials.status }).from(routerCredentials).where(eq(routerCredentials.publicKey, publicKey)));
    return row;
  }

  private async refuseKey(nas: NasRow, ownerId: string | null): Promise<never> {
    await this.db.withTenant(nas.tenantId, (tx) => tx.update(nasDevices).set({ needsNewKey: true, lastError: KEY_TAKEN }).where(eq(nasDevices.id, nas.id)));
    if (ownerId !== nas.id) {
      await this.alerts.notify({
        kind: `router.key_taken:${nas.id}`,
        title: 'A router tried to register a key that is not its own',
        body: `Router "${nas.name}" sent a tunnel key that belongs to another router or was cancelled. It was refused and the other router is not affected. Often this is a copied configuration; a new setup link makes a new key.`,
        severity: 'critical',
        tenantId: nas.tenantId,
        metadata: { nasId: nas.id },
      });
    }
    throw new AppError(409, 'ROUTER_KEY_TAKEN', KEY_TAKEN);
  }

  // ---------------------------------------------------------------- changing keys

  /** A second set beside the one in use. The router gets it through a one-time link. */
  async prepareNewSet(tx: Tx, nas: NasRow, staffId: string): Promise<string> {
    if (!nas.tunnelIp || !nas.wgPublicKey || nas.blockedAt) throw badRequest('NO_KEYS_TO_CHANGE', 'This router has no working keys yet. Use its setup command instead.');
    if (!(await this.hub.reports()).some((r) => r.state === 'ok')) {
      throw unprocessable('HUB_CANNOT_PROVE', "NetPort can't check new keys right now: no hub answered, or the hub needs an update first. The router keeps its keys.");
    }
    await this.clearNext(tx, nas.id);
    const [set] = await tx
      .insert(routerCredentials)
      .values({
        tenantId: nas.tenantId,
        nasId: nas.id,
        status: 'waiting',
        tunnelIp: await this.allocateTunnelIp(tx),
        radiusSecretEnc: nas.mode === 'radius' ? encryptSecret(randomAlnum(32), nas.tenantId) : null,
        createdById: staffId,
      })
      .returning({ id: routerCredentials.id });
    return set.id;
  }

  /** Gives up a change that is not finished; the router stays on its present keys. */
  async cancelChange(nasId: string) {
    const key = await this.db.tx(async (tx) => {
      const [nas] = await tx.select({ id: nasDevices.id }).from(nasDevices).where(eq(nasDevices.id, nasId));
      if (!nas) throw notFound('Router', 'NAS_NOT_FOUND');
      return this.clearNext(tx, nasId);
    });
    if (key) await this.confirmGone(key);
    return { success: true };
  }

  /** A set that never came into use. One without a key leaves no trace; a key stays on record as cancelled. */
  private async clearNext(tx: Tx, nasId: string): Promise<string | null> {
    await tx.delete(routerCredentials).where(and(eq(routerCredentials.nasId, nasId), eq(routerCredentials.status, 'waiting')));
    const [row] = await tx
      .update(routerCredentials)
      .set({ status: 'cancelled', cancelledAt: new Date(), cancelReason: 'not_used' })
      .where(and(eq(routerCredentials.nasId, nasId), eq(routerCredentials.status, 'pending')))
      .returning({ key: routerCredentials.publicKey });
    return row?.key ?? null;
  }

  private async endActive(tx: Tx, nasId: string, reason: string) {
    const mine = and(eq(routerCredentials.nasId, nasId), eq(routerCredentials.status, 'active'));
    await this.handOver(tx, mine);
    await tx
      .update(routerCredentials)
      .set({ status: 'cancelled', cancelledAt: new Date(), cancelReason: reason })
      .where(mine);
  }

  /**
   * From before keys were unique, two routers can share one. When the first moves to new keys, the
   * shared key becomes the other router's own instead of being cancelled, so that router stays online.
   */
  private handOver(tx: Tx, which: SQL | undefined) {
    return tx.execute(sql`
      update ${routerCredentials} set nas_id = n.id, tenant_id = n.tenant_id, tunnel_ip = n.tunnel_ip, status = 'active', ends_at = null, radius_secret_enc = null, agent_token_hash = null
      from ${nasDevices} n
      where ${which} and n.wg_public_key = ${routerCredentials.publicKey} and n.id is distinct from ${routerCredentials.nasId} and n.blocked_at is null
        and not exists (select 1 from ${routerCredentials} o where o.nas_id = n.id and o.status = 'active')`);
  }

  /** The router connected with its new key: it becomes the one in use. */
  async promote(credentialId: string): Promise<void> {
    const done = await this.db.asSystem(async (tx) => {
      const [set] = await tx.select().from(routerCredentials).where(and(eq(routerCredentials.id, credentialId), eq(routerCredentials.status, 'pending'))).for('update');
      if (!set?.nasId || !set.publicKey) return null;
      const [nas] = await tx.select().from(nasDevices).where(eq(nasDevices.id, set.nasId)).for('update');
      if (!nas?.tunnelIp || nas.blockedAt) return null;
      const now = new Date();
      const ownAddress = set.tunnelIp;
      if (ownAddress) {
        await tx
          .update(routerCredentials)
          .set({ status: 'retiring', endsAt: new Date(now.getTime() + RETIRE_MS), tunnelIp: nas.tunnelIp, radiusSecretEnc: nas.radiusSecretEnc, agentTokenHash: nas.agentTokenHash })
          .where(and(eq(routerCredentials.nasId, nas.id), eq(routerCredentials.status, 'active')));
      } else await this.endActive(tx, nas.id, 'replaced'); // one address holds one key
      await tx
        .update(nasDevices)
        .set({
          wgPublicKey: set.publicKey,
          needsNewKey: false,
          lastError: null,
          ...(ownAddress
            ? {
                tunnelIp: ownAddress,
                ...(nas.host === nas.tunnelIp ? { host: ownAddress } : {}),
                ...(set.radiusSecretEnc ? { radiusSecretEnc: set.radiusSecretEnc } : {}),
                ...(set.agentTokenHash ? { agentTokenHash: set.agentTokenHash } : {}),
              }
            : {}),
        })
        .where(eq(nasDevices.id, nas.id));
      const tunnelIp = ownAddress ?? nas.tunnelIp;
      await tx.update(routerCredentials).set({ status: 'active', provenAt: now, tunnelIp, radiusSecretEnc: null, agentTokenHash: null }).where(eq(routerCredentials.id, set.id));
      return { nasId: nas.id, tenantId: nas.tenantId, publicKey: set.publicKey, tunnelIp };
    });
    if (!done) return;
    this.logger.log({ nasId: done.nasId }, 'Router moved to its new keys');
    await this.hub.addPeer(done).catch((err: Error) => this.logger.warn({ nasId: done.nasId, err: err.message }, 'New key is in use, but a hub did not take it yet; the next sync repeats it'));
  }

  /** Did a router connect with the key it is waiting to prove? */
  async checkProof(nasId: string): Promise<void> {
    if (!this.hub.enabled) return;
    await this.takeReports(await this.hub.reports(), nasId);
  }

  // ---------------------------------------------------------------- blocking

  /** Ends every set of a router at once. It only comes back through a new setup link, with a new key. */
  async block(nasId: string, reason = 'blocked') {
    const keys = await this.db.tx(async (tx) => {
      const [nas] = await tx.select().from(nasDevices).where(eq(nasDevices.id, nasId)).for('update');
      if (!nas) throw notFound('Router', 'NAS_NOT_FOUND');
      if (!nas.tunnelIp) throw badRequest('NOT_BLOCKABLE', 'This router was added by hand and has no NetPort tunnel. Change its password on the router instead.');
      const now = new Date();
      await tx.delete(routerCredentials).where(and(eq(routerCredentials.nasId, nasId), eq(routerCredentials.status, 'waiting')));
      const ended = await tx
        .update(routerCredentials)
        .set({ status: 'cancelled', cancelledAt: now, cancelReason: reason })
        .where(and(eq(routerCredentials.nasId, nasId), ne(routerCredentials.status, 'cancelled')))
        .returning({ key: routerCredentials.publicKey });
      await tx.update(routerOnboardingTokens).set({ usedAt: now }).where(and(eq(routerOnboardingTokens.nasId, nasId), isNull(routerOnboardingTokens.usedAt)));
      await tx
        .update(nasDevices)
        .set({
          blockedAt: nas.blockedAt ?? now,
          needsNewKey: true,
          wgPublicKey: null,
          agentTokenHash: null,
          status: 'offline',
          ...(nas.mode === 'radius' ? { radiusSecretEnc: encryptSecret(randomAlnum(32), nas.tenantId) } : {}),
        })
        .where(eq(nasDevices.id, nasId));
      return ended.map((e) => e.key).filter((k): k is string => !!k);
    });
    for (const k of keys) await this.confirmGone(k);
    return { success: true };
  }

  /** Removes a cancelled key from the hubs and notes which ones no longer have it. */
  private async confirmGone(publicKey: string) {
    if (!this.hub.enabled) return;
    const hubs = await this.hub.dropKey(publicKey).catch(() => []);
    for (const h of hubs) await this.markConfirmed(h, [publicKey]);
  }

  private markConfirmed(hub: string, keys: string[]) {
    return this.db.asSystem((tx) =>
      tx
        .update(routerCredentials)
        .set({ hubsConfirmed: sql`array_append(${routerCredentials.hubsConfirmed}, ${hub}::text)` })
        .where(and(inArray(routerCredentials.publicKey, keys), eq(routerCredentials.status, 'cancelled'), sql`not (${hub}::text = any(${routerCredentials.hubsConfirmed}))`)),
    );
  }

  // ---------------------------------------------------------------- the list every hub gets

  /** NetPort's complete list, with a version, so a hub can tell a newer list from an older one. */
  async list() {
    return this.db.asSystem(async (tx) => {
      const [{ version }] = (await tx.execute<{ version: string }>(sql`select (extract(epoch from clock_timestamp()) * 1000)::bigint::text as version`)).rows;
      const inUse = await tx.select({ publicKey: nasDevices.wgPublicKey, tunnelIp: nasDevices.tunnelIp }).from(nasDevices).where(and(isNotNull(nasDevices.wgPublicKey), isNotNull(nasDevices.tunnelIp)));
      const sets = await tx
        .select({ publicKey: routerCredentials.publicKey, tunnelIp: routerCredentials.tunnelIp, status: routerCredentials.status })
        .from(routerCredentials)
        .where(
          and(
            isNotNull(routerCredentials.publicKey),
            or(inArray(routerCredentials.status, ['pending', 'retiring']), and(eq(routerCredentials.status, 'cancelled'), gt(routerCredentials.cancelledAt, new Date(Date.now() - REPEAT_CANCELLED_MS)))),
          ),
        );
      const beside = sets.filter((s) => s.status !== 'cancelled' && s.tunnelIp);
      const cancelled = new Set(sets.filter((s) => s.status === 'cancelled').map((s) => s.publicKey!));
      return {
        version: Number(version),
        peers: [...inUse, ...beside].filter((p) => !cancelled.has(p.publicKey!)).map((p) => ({ publicKey: p.publicKey!, tunnelIp: p.tunnelIp! })),
        cancelled: [...cancelled],
        probes: sets.filter((s) => s.status === 'pending' && !s.tunnelIp).map((s) => s.publicKey!),
      };
    });
  }

  /** The same list in the form a hub asks for when it starts. */
  async listForHub() {
    const { version, peers, cancelled, probes } = await this.list();
    return { peers, cancelled, probes, list: { version, part: 0, parts: 1, total: peers.length } };
  }

  /** Every few minutes: old sets end, every hub gets the whole list, and says what it holds. */
  async sync(): Promise<{ routers: number; hubs: number }> {
    if (!this.hub.enabled) return { routers: 0, hubs: 0 };
    await this.tidy();
    const { version, peers, cancelled, probes } = await this.list();
    if (!peers.length && !cancelled.length && !probes.length) return { routers: 0, hubs: 0 };
    const settings = new Map((await this.db.asSystem((tx) => tx.select().from(routerHubs))).map((h) => [h.name, h]));
    const results = new Map<string, HubSyncResult>();
    const hubs = await this.hub.syncPeers(peers, {
      version,
      cancelled,
      probes,
      cleanupOf: (name) => ({ removeUnknown: settings.get(name)?.cleanup ?? false, confirmed: settings.get(name)?.confirmedKeys ?? [] }),
      onResult: (name, r) => results.set(name, r),
    });
    for (const [name, r] of results) await this.saveResult(name, version, cancelled, r, settings.get(name)?.removedKeys ?? []);
    await this.takeReports(await this.hub.reports());
    await this.alertLateCancellations();
    return { routers: peers.length, hubs };
  }

  private async saveResult(hub: string, version: number, cancelled: string[], r: HubSyncResult, removedBefore: (HubKey & { at: string })[]) {
    if (!r.complete) return;
    const now = new Date();
    if (cancelled.length) await this.markConfirmed(hub, cancelled);
    const unknown = r.unknown ?? [];
    const removed = r.removed ?? [];
    const values = {
      listVersion: version,
      listAppliedAt: now,
      unknownKeys: unknown,
      removedKeys: [...removedBefore, ...removed.map((p) => ({ ...p, at: now.toISOString() }))].filter((p) => now.getTime() - Date.parse(p.at) < KEEP_REMOVED_MS),
      // Confirming covers the keys that were shown, once.
      ...(unknown.length ? {} : { confirmedKeys: [] }),
    };
    await this.db.asSystem((tx) => tx.insert(routerHubs).values({ name: hub, ...values }).onConflictDoUpdate({ target: routerHubs.name, set: values }));
    if (unknown.length) {
      await this.alerts.notify({
        kind: `router.unknown_keys:${hub}`,
        title: `Hub ${hub} holds ${unknown.length} router key${unknown.length === 1 ? '' : 's'} NetPort does not know`,
        body: 'They were not removed. Find out whose they are, then confirm them in the router identity report.',
        severity: 'warning',
        metadata: { hub, unknown: unknown.length },
      });
    }
  }

  /** Sets whose time is over. */
  private async tidy() {
    const now = Date.now();
    await this.db.asSystem(async (tx) => {
      // A key registered while the old version was still running during a deploy.
      await tx.execute(sql`
        insert into ${routerCredentials} (tenant_id, nas_id, status, public_key, tunnel_ip, registered_at)
        select n.tenant_id, n.id, 'active', n.wg_public_key, n.tunnel_ip, now() from ${nasDevices} n
        where n.wg_public_key is not null and not exists (select 1 from ${routerCredentials} c where c.nas_id = n.id and c.status = 'active')
        on conflict do nothing`);
      await tx.execute(sql`
        update ${routerCredentials} set public_key = n.wg_public_key, proven_at = null from ${nasDevices} n
        where ${routerCredentials.nasId} = n.id and ${routerCredentials.status} = 'active' and ${routerCredentials.publicKey} <> n.wg_public_key
          and not exists (select 1 from ${routerCredentials} o where o.public_key = n.wg_public_key)`);
      const removed = and(isNull(routerCredentials.nasId), ne(routerCredentials.status, 'cancelled'));
      const ended = and(eq(routerCredentials.status, 'retiring'), lt(routerCredentials.endsAt, new Date(now)));
      await this.handOver(tx, or(removed, ended));
      const over = { status: 'cancelled' as const, cancelledAt: new Date(now) };
      await tx.update(routerCredentials).set({ ...over, cancelReason: 'router_removed' }).where(removed);
      await tx.update(routerCredentials).set({ ...over, cancelReason: 'changed' }).where(ended);
      await tx.delete(routerCredentials).where(and(eq(routerCredentials.status, 'waiting'), lt(routerCredentials.createdAt, new Date(now - UNUSED_SET_MS))));
    });
  }

  /** Reads what the hubs hold: proves keys, and gives up new sets that never connected. */
  async takeReports(reports: HubReport[], onlyNas?: string) {
    const answered = reports.filter((r) => r.state === 'ok');
    // No hub can check keys yet: the setup link stays the only proof, as it was.
    const cannotCheck = reports.length > 0 && reports.every((r) => r.state === 'old');
    const now = new Date();
    if (!onlyNas) {
      for (const r of answered) {
        const values = { reportedAt: now, report: r.peers };
        await this.db.asSystem((tx) => tx.insert(routerHubs).values({ name: r.hub, ...values }).onConflictDoUpdate({ target: routerHubs.name, set: values }));
      }
    }
    const connected = [...new Set(answered.flatMap((r) => r.peers.filter((p) => p.handshakeAt).map((p) => p.publicKey)))];
    const { proven, late } = await this.db.asSystem(async (tx) => {
      if (connected.length && !onlyNas) {
        await tx.update(routerCredentials).set({ provenAt: now }).where(and(inArray(routerCredentials.publicKey, connected), eq(routerCredentials.status, 'active'), isNull(routerCredentials.provenAt)));
      }
      const pending = await tx
        .select()
        .from(routerCredentials)
        .where(and(eq(routerCredentials.status, 'pending'), onlyNas ? eq(routerCredentials.nasId, onlyNas) : undefined));
      const seen = new Set(connected);
      // Only when every hub answered: the router may be connected to the one that is silent.
      const sure = answered.length > 0 && answered.length === reports.length;
      return {
        proven: pending.filter((p) => seen.has(p.publicKey!) || (cannotCheck && !p.tunnelIp)),
        late: sure ? pending.filter((p) => !seen.has(p.publicKey!) && now.getTime() - (p.registeredAt ?? now).getTime() > PROVE_MS) : [],
      };
    });
    for (const p of proven) await this.promote(p.id);
    for (const p of late) {
      await this.db.asSystem(async (tx) => {
        await tx.update(routerCredentials).set({ status: 'cancelled', cancelledAt: now, cancelReason: 'not_connected' }).where(and(eq(routerCredentials.id, p.id), eq(routerCredentials.status, 'pending')));
        await tx
          .update(nasDevices)
          .set(
            p.tunnelIp
              ? { lastError: 'The new keys did not connect within 30 minutes. This router stays on its old keys.' }
              : { lastError: "The router's new tunnel key did not connect within 30 minutes. Create a new setup link and run it again.", needsNewKey: true },
          )
          .where(eq(nasDevices.id, p.nasId!));
      });
      await this.confirmGone(p.publicKey!);
    }
  }

  private async alertLateCancellations() {
    const hubs = [...new Set(hubUrls().map(hubName))];
    const late = await this.db.asSystem((tx) =>
      tx
        .select({ key: routerCredentials.publicKey, tenantId: routerCredentials.tenantId, nasId: routerCredentials.nasId, confirmed: routerCredentials.hubsConfirmed })
        .from(routerCredentials)
        .where(
          and(
            eq(routerCredentials.status, 'cancelled'),
            isNotNull(routerCredentials.publicKey),
            gt(routerCredentials.cancelledAt, new Date(Date.now() - REPEAT_CANCELLED_MS)),
            lt(routerCredentials.cancelledAt, new Date(Date.now() - CANCEL_LATE_MS)),
            sql`cardinality(${routerCredentials.hubsConfirmed}) < ${hubs.length}`,
          ),
        ),
    );
    // A hub with an older version only takes them one at a time.
    const waiting = new Set<string>();
    for (const l of late) {
      const gone = new Set([...l.confirmed, ...(await this.hub.dropKey(l.key!).catch(() => []))]);
      for (const h of gone) if (!l.confirmed.includes(h)) await this.markConfirmed(h, [l.key!]);
      for (const h of hubs) if (!gone.has(h)) waiting.add(h);
    }
    if (!waiting.size) return;
    await this.alerts.notify({
      kind: 'router.cancel_waiting',
      title: `A cancelled router key is still on ${[...waiting].join(', ')}`,
      body: 'It was cancelled more than 10 minutes ago and that hub has not confirmed it. The key goes as soon as the hub answers.',
      severity: 'critical',
      metadata: { hubs: [...waiting] },
    });
  }
}
