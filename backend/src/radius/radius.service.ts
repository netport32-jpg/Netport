import { Injectable, Logger } from '@nestjs/common';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, nasDevices, plans, radiusSessions, serviceAccounts, subscriberDevices, subscriptions, tenantSettings } from '../database/schema';
import { addValidity } from '../billing/period';
import { validityOf } from '../billing/billing.service';
import { decryptSecret } from '../common/crypto';
import { decide, type Decision } from './radius-policy';
import { PROVEN_ADDRESS } from './router-identity';
import { RouterIdentityService, type RadiusNas } from './router-identity.service';
import { DevicesService } from '../hotspot/devices.service';
import { isMacUsername, normalizeMac } from '../hotspot/chap';
import { AccessVouchersService } from '../resale/access-vouchers.service';

/**
 * FreeRADIUS rlm_rest JSON (body = json): `{"User-Name": {"type": "string", "value": ["x"]}}`.
 * Flat `{"User-Name": "x"}` is accepted too (tests, other RADIUS servers).
 */
export type RadiusAttrs = Record<string, unknown>;

export function attr(attrs: RadiusAttrs, name: string): string | undefined {
  const v = attrs[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (typeof v === 'object' && 'value' in (v)) {
    const inner = (v).value;
    const first = Array.isArray(inner) ? inner[0] : inner;
    return first === undefined || first === null ? undefined : String(first);
  }
  return undefined;
}

/** The address a router gives, and the one the hub proved. A proof that is not exactly one address is no proof. */
export function addressesOf(attrs: RadiusAttrs): { claimed?: string; proven?: string } {
  const v = attrs[PROVEN_ADDRESS];
  const inner = v && typeof v === 'object' && 'value' in v ? v.value : v;
  const clear = !Array.isArray(inner) || inner.length === 1;
  return { claimed: attr(attrs, 'NAS-IP-Address') ?? attr(attrs, 'Packet-Src-IP-Address'), proven: clear ? attr(attrs, PROVEN_ADDRESS) : undefined };
}

const num = (attrs: RadiusAttrs, name: string) => {
  const v = Number(attr(attrs, name));
  return Number.isFinite(v) && v >= 0 ? v : 0;
};

/**
 * rlm_rest response: list-qualified attribute names. Every value is sent with do_xlat=false:
 * rlm_rest expands `%{...}` in values by default, and a subscriber-chosen password must never
 * be interpreted by the RADIUS server.
 */
export type RestValue = { value: string | number; do_xlat: false; op: ':=' };
export type RestReply = Record<string, RestValue>;

const literal = (value: string | number): RestValue => ({ value, do_xlat: false, op: ':=' });

export function toRest(attrs: Record<string, string | number>): RestReply {
  return Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, literal(v)]));
}

function decisionToRest(decision: Decision): RestReply {
  if (decision.result === 'reject') return toRest({ 'control:Auth-Type': 'Reject', 'reply:Reply-Message': decision.message });
  const out: Record<string, string | number> = { 'control:Cleartext-Password': decision.password };
  for (const [k, v] of Object.entries(decision.reply)) out[`reply:${k}`] = v;
  return toRest(out);
}

export { normalizeMac } from '../hotspot/chap';

/**
 * The decision service FreeRADIUS calls on every login and accounting packet. Which router is
 * speaking is decided by RouterIdentityService, from the tunnel address the hub proved.
 */
@Injectable()
export class RadiusService {
  private readonly logger = new Logger(RadiusService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly devices: DevicesService,
    private readonly vouchers: AccessVouchersService,
    private readonly identity: RouterIdentityService,
  ) {}

  /** Dynamic client lookup: FreeRADIUS asks for the shared secret of an unknown source IP. */
  async client(ip: string, proven?: string): Promise<RestReply | null> {
    const [{ nas }] = await this.identity.identify([{ claimed: ip, proven }]);
    if (!nas?.radiusSecretEnc || nas.mode !== 'radius') return null;
    return toRest({
      'control:FreeRADIUS-Client-IP-Address': ip,
      'control:FreeRADIUS-Client-Secret': decryptSecret(nas.radiusSecretEnc, nas.tenantId),
      'control:FreeRADIUS-Client-Shortname': nas.id,
      'control:FreeRADIUS-Client-NAS-Type': 'other',
    });
  }

  async authorize(attrs: RadiusAttrs): Promise<RestReply> {
    const username = attr(attrs, 'User-Name')?.trim();
    const [{ nas, refused }] = await this.identity.identify([addressesOf(attrs)]);
    if (refused) return decisionToRest({ result: 'reject', message: 'This router could not be verified', reason: 'router_not_proven' });
    if (!nas || !username) return decisionToRest({ result: 'reject', message: 'Unknown router or user', reason: 'no_nas' });
    const seen = { mac: normalizeMac(attr(attrs, 'Calling-Station-Id')), ip: attr(attrs, 'Framed-IP-Address') ?? null, nasId: nas.id };

    const decision = await this.db.withTenant(nas.tenantId, async (tx) => {
      if (isMacUsername(username)) {
        // Hotspot MAC login: only devices bound to an account get in; the router sent the MAC as
        // both username and password, so that is what the password must match.
        const mac = normalizeMac(username)!;
        const device = await this.devices.findByMac(tx, mac);
        if (!device) {
          // A device that redeemed a voucher reconnects without the code while it runs.
          const v = await this.vouchers.byMac(tx, mac);
          if (!v) return { result: 'reject', message: 'Unknown device', reason: 'unknown_device' } satisfies Decision;
          const vd = await this.vouchers.decide(tx, v, { nasId: nas.id, mac, password: username });
          return vd.result === 'reject' ? vd : { ...vd, password: username };
        }
        const d = await this.evaluate(tx, nas.tenantId, device.username, mac);
        if (d.decision.result === 'accept') await this.devices.touch(tx, device.device.id, seen);
        return d.decision.result === 'reject' ? d.decision : { ...d.decision, password: username };
      }
      const d = await this.evaluate(tx, nas.tenantId, username, seen.mac);
      if (!d.account) return this.voucherLogin(tx, nas, username, seen);
      // Credential login on a hotspot: the device joins the account, within the package's limit.
      if (d.decision.result === 'accept' && d.account?.type === 'hotspot' && seen.mac) {
        const bound = await this.devices.bind(tx, { tenantId: nas.tenantId, serviceAccountId: d.account.id, customerId: d.account.customerId, mac: seen.mac, nasId: nas.id, ip: seen.ip, limit: d.deviceLimit });
        if (bound === 'limit') {
          return { result: 'reject', message: `This package allows ${d.deviceLimit} device${d.deviceLimit === 1 ? '' : 's'}. Remove one on the Wi-Fi page.`, reason: 'device_limit' } satisfies Decision;
        }
      }
      return d.decision;
    });
    if (decision.result !== 'accept') this.logger.log({ nasId: nas.id, username, result: decision.result, reason: decision.reason }, 'RADIUS login not accepted');
    return decisionToRest(decision);
  }

  /**
   * No account by that name: maybe a voucher code typed on the router's login page. Wrong
   * codes count towards the device's lockout; the voucher only starts when a session does.
   */
  private async voucherLogin(tx: Tx, nas: { id: string; tenantId: string }, username: string, seen: { mac: string | null; ip: string | null }): Promise<Decision> {
    if (await this.vouchers.lockedOut(tx, { mac: seen.mac, nasId: nas.id })) {
      return { result: 'reject', message: 'Too many wrong codes. Try again in a few minutes.', reason: 'voucher_locked' };
    }
    const v = await this.vouchers.byCode(tx, nas.tenantId, username);
    if (!v) {
      if (seen.mac) await this.vouchers.recordAttempt(tx, { tenantId: nas.tenantId, nasId: nas.id, mac: seen.mac, ip: seen.ip, ok: false });
      return { result: 'reject', message: 'Unknown account or voucher', reason: 'no_account' };
    }
    return this.vouchers.decide(tx, v, { nasId: nas.id, mac: seen.mac, password: username });
  }

  /** What a login for `username` gets right now (also used to CoA a live session after a change). */
  async decisionFor(tenantId: string, username: string): Promise<Decision> {
    return (await this.db.withTenant(tenantId, (tx) => this.evaluate(tx, tenantId, username, null))).decision;
  }

  /**
   * Decision plus the account it is about. A session from `currentMac` does not count against
   * the device limit (the same phone reconnecting before its old session timed out).
   */
  private async evaluate(tx: Tx, tenantId: string, username: string, currentMac: string | null) {
    const [row] = await tx
      .select({ sa: serviceAccounts, customerStatus: customers.status, sub: subscriptions, plan: plans, timezone: tenantSettings.timezone })
      .from(serviceAccounts)
      .innerJoin(customers, eq(customers.id, serviceAccounts.customerId))
      .leftJoin(subscriptions, eq(subscriptions.customerId, serviceAccounts.customerId))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .leftJoin(tenantSettings, eq(tenantSettings.tenantId, serviceAccounts.tenantId))
      .where(and(eq(serviceAccounts.username, username), isNull(customers.deletedAt)))
      .limit(1);
    if (!row?.sa.passwordEnc) {
      return { decision: decide({ account: null, customerStatus: null, subscription: null, plan: null, openSessions: 0 }), account: null, deviceLimit: 1 };
    }
    const [{ open }] = await tx
      .select({ open: count() })
      .from(radiusSessions)
      .where(
        and(
          eq(radiusSessions.serviceAccountId, row.sa.id),
          isNull(radiusSessions.stoppedAt),
          sql`${radiusSessions.updatedAt} > now() - interval '15 minutes'`,
          currentMac ? sql`${radiusSessions.callingStationId} is distinct from ${currentMac}` : undefined,
          // Hotspot: a device removed from the account stops counting at once, even if its
          // session has not reported Stop yet.
          row.sa.type === 'hotspot'
            ? sql`exists (select 1 from ${subscriberDevices} d where d.service_account_id = ${row.sa.id} and d.mac = ${radiusSessions.callingStationId})`
            : undefined,
        ),
      );
    const decision = decide({
      account: { type: row.sa.type, status: row.sa.status, profile: row.sa.profile, password: decryptSecret(row.sa.passwordEnc, tenantId), framedIp: row.sa.framedIp },
      customerStatus: row.customerStatus,
      subscription: row.sub ? { status: row.sub.status, expiresAt: row.sub.expiresAt } : null,
      plan: row.plan,
      openSessions: Number(open),
      usedBytes: row.plan?.dataCapMb && row.sub?.expiresAt ? await this.periodUsage(tx, row.sa.customerId, row.sub.expiresAt, row.plan) : 0,
      timezone: row.timezone ?? undefined,
    });
    return { decision, account: row.sa, deviceLimit: Math.max(1, row.plan?.deviceLimit ?? 1) };
  }

  /**
   * Bytes used in the current period: the period that ends at `expiresAt` started one validity
   * earlier. A session spanning the boundary counts in full (in the subscriber's favour only when
   * it started after the boundary).
   */
  private async periodUsage(tx: Tx, customerId: string, expiresAt: Date, plan: typeof plans.$inferSelect): Promise<number> {
    const v = validityOf(plan);
    const start = new Date(expiresAt.getTime() - (addValidity(expiresAt, v).getTime() - expiresAt.getTime()));
    const [{ used }] = await tx
      .select({ used: sql<string>`coalesce(sum(${radiusSessions.inputBytes} + ${radiusSessions.outputBytes}), 0)` })
      .from(radiusSessions)
      .where(and(eq(radiusSessions.customerId, customerId), sql`${radiusSessions.startedAt} >= ${start}`));
    return Number(used);
  }

  /**
   * Interim updates from a hub, many at once. A million customers send thousands a second, so the
   * usual case (a session we know) is one statement for the whole batch. Only counters move, exactly
   * as in `accounting`; sessions we have not seen go through it one by one.
   */
  async accountingBatch(all: { attrs: RadiusAttrs; at: Date }[]): Promise<{ updated: number; single: number; refused?: number }> {
    const who = await this.identity.identify(all.map((e) => addressesOf(e.attrs)));
    const events = all.map((e, i) => ({ ...e, ...who[i] })).filter((e) => !e.refused);
    const rows = events.map(({ attrs, at, nas }, i) => ({
      i,
      nas: nas?.id ?? null,
      sid: attr(attrs, 'Acct-Session-Id') ?? '',
      at: at.toISOString(),
      secs: Math.round(num(attrs, 'Acct-Session-Time')),
      inb: num(attrs, 'Acct-Input-Gigawords') * 2 ** 32 + num(attrs, 'Acct-Input-Octets'),
      outb: num(attrs, 'Acct-Output-Gigawords') * 2 ** 32 + num(attrs, 'Acct-Output-Octets'),
      fip: attr(attrs, 'Framed-IP-Address') ?? null,
      interim: attr(attrs, 'Acct-Status-Type') === 'Interim-Update',
    }));
    // Only sessions of the router that was identified above. Rows are locked in id order: two hubs can't deadlock.
    const res = await this.db.asSystem((tx) =>
      tx.execute<{ i: number }>(sql`
        with e as (
          select * from jsonb_to_recordset(${JSON.stringify(rows.filter((r) => r.interim && r.sid && r.nas))}::jsonb)
            as x(i int, nas uuid, sid text, at timestamptz, secs int, inb bigint, outb bigint, fip text)
        ), m as materialized (
          select s.id, e.* from e
          join ${nasDevices} n on n.id = e.nas
          join ${radiusSessions} s on s.tenant_id = n.tenant_id and s.nas_id = n.id and s.acct_session_id = e.sid
          order by s.id for update of s
        ), u as (
          update ${radiusSessions} s set
            updated_at = greatest(s.updated_at, m.at), session_seconds = greatest(s.session_seconds, m.secs),
            input_bytes = greatest(s.input_bytes, m.inb), output_bytes = greatest(s.output_bytes, m.outb),
            framed_ip = coalesce(m.fip, s.framed_ip)
          from m where s.id = m.id
        )
        select i from m`),
    );
    const done = new Set(res.rows.map((r) => r.i));
    const rest = events.filter((_, i) => !done.has(i));
    for (const e of rest) await this.record(e.nas, e.attrs, e.at);
    const refused = all.length - events.length;
    return { updated: done.size, single: rest.length, ...(refused ? { refused } : {}) };
  }

  /** Accounting Start / Interim-Update / Stop. Idempotent per (router, Acct-Session-Id). */
  async accounting(attrs: RadiusAttrs, now = new Date()): Promise<void> {
    const [{ nas }] = await this.identity.identify([addressesOf(attrs)]);
    await this.record(nas, attrs, now);
  }

  private async record(nas: RadiusNas | undefined, attrs: RadiusAttrs, now: Date): Promise<void> {
    const sessionId = attr(attrs, 'Acct-Session-Id');
    const username = attr(attrs, 'User-Name');
    if (!nas || !sessionId || !username) return;
    const kind = attr(attrs, 'Acct-Status-Type');
    if (kind !== 'Start' && kind !== 'Interim-Update' && kind !== 'Stop') return; // Accounting-On/Off etc.

    const GIGA = 2 ** 32;
    const inputBytes = num(attrs, 'Acct-Input-Gigawords') * GIGA + num(attrs, 'Acct-Input-Octets');
    const outputBytes = num(attrs, 'Acct-Output-Gigawords') * GIGA + num(attrs, 'Acct-Output-Octets');
    const sessionSeconds = Math.round(num(attrs, 'Acct-Session-Time'));

    await this.db.withTenant(nas.tenantId, async (tx) => {
      const mac = normalizeMac(attr(attrs, 'Calling-Station-Id'));
      const device = isMacUsername(username) ? await this.devices.findByMac(tx, normalizeMac(username)!) : null;
      const [sa] = device
        ? [{ id: device.device.serviceAccountId, customerId: device.device.customerId }]
        : await tx.select({ id: serviceAccounts.id, customerId: serviceAccounts.customerId }).from(serviceAccounts).where(eq(serviceAccounts.username, username)).limit(1);
      // Voucher sessions: the session really started, so the voucher starts (and binds this device).
      const voucher = sa ? null : isMacUsername(username) ? await this.vouchers.byMac(tx, normalizeMac(username)!) : await this.vouchers.byCode(tx, nas.tenantId, username);
      if (voucher && kind !== 'Stop') await this.vouchers.activate(tx, voucher.voucher.id, { nasId: nas.id, mac });
      await tx
        .insert(radiusSessions)
        .values({
          tenantId: nas.tenantId,
          nasId: nas.id,
          serviceAccountId: sa?.id ?? null,
          customerId: sa?.customerId ?? null,
          voucherId: voucher?.voucher.id ?? null,
          acctSessionId: sessionId,
          username,
          framedIp: attr(attrs, 'Framed-IP-Address') ?? null,
          callingStationId: mac,
          startedAt: new Date(now.getTime() - sessionSeconds * 1000),
          updatedAt: now,
          stoppedAt: kind === 'Stop' ? now : null,
          sessionSeconds,
          inputBytes,
          outputBytes,
          terminateCause: kind === 'Stop' ? (attr(attrs, 'Acct-Terminate-Cause') ?? null) : null,
        })
        .onConflictDoUpdate({
          target: [radiusSessions.tenantId, radiusSessions.nasId, radiusSessions.acctSessionId],
          set: {
            updatedAt: sql`greatest(${radiusSessions.updatedAt}, ${now})`,
            // Counters only move forward (duplicate / reordered packets cannot rewind usage).
            sessionSeconds: sql`greatest(${radiusSessions.sessionSeconds}, ${sessionSeconds})`,
            inputBytes: sql`greatest(${radiusSessions.inputBytes}, ${inputBytes})`,
            outputBytes: sql`greatest(${radiusSessions.outputBytes}, ${outputBytes})`,
            framedIp: sql`coalesce(excluded.framed_ip, ${radiusSessions.framedIp})`,
            ...(kind === 'Stop'
              ? { stoppedAt: sql`coalesce(${radiusSessions.stoppedAt}, ${now})`, terminateCause: attr(attrs, 'Acct-Terminate-Cause') ?? null }
              : {}),
          },
        });
    });
  }
}
