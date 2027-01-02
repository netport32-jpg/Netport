import type { PlatformRole } from '../database/schema';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { env } from '../config/env';
import { limitFor, timeLeft, whyOver } from '../config/session-limits';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  platformUsers,
  resellers,
  sessions,
  staffRoleAssignments,
  staffRolePermissions,
  staffRoles,
  staffUsers,
  tenants,
  type PrincipalType,
} from '../database/schema';
import { hashToken, randomToken } from '../common/crypto';
import { unauthorized } from '../common/errors';
import { currentStore } from '../common/context';
import { BLOCKED_MESSAGE, signInAccess } from './pay-only.rules';
import { signAccessToken } from './tokens';
import { MfaService } from './mfa/mfa.service';
import { withImpliedPermissions } from '../common/permissions';
import { shownCodes } from '../tax/tax-open';

export interface SessionUser {
  id: string;
  ispId: string | null;
  fullName: string;
  email: string;
  phone: string;
  /** Subscribers only; empty string for staff and platform owners. */
  accountNumber: string;
  status: 'active' | 'suspended' | 'pending' | 'expired';
  createdAt: string;
}

export interface SessionTenant {
  id: string;
  slug: string;
  name: string;
  status: string;
}

/** Response body of every login / refresh / invite-accept endpoint. Refresh token travels only in the httpOnly cookie. */
export interface SessionPayload {
  accessToken: string;
  expiresAt: string;
  role: PrincipalType;
  user: SessionUser;
  tenant: SessionTenant | null;
  permissions: string[];
  staffRoles: { id: string; name: string; slug: string }[];
  /** Staff and platform owners: two-step sign-in state, for the setup banner and step-up prompts. */
  security?: SessionSecurity;
  /** Subscribers given a temporary password must choose their own before anything else. */
  mustChangePassword?: boolean;
  /** Subscribers suspended for not paying: the app shows only what they owe, paying and contacting the ISP. */
  payOnly?: boolean;
  /** NetPort support inside an ISP console (src/support-access). */
  support?: { grantId: string; level: 'view' | 'fix'; expiresAt: string };
  /** NetPort team members: what they may change in the platform console. */
  platformRole?: PlatformRole;
  /** Staff and platform team: when this sign-in ends by itself. Lengths of time, so a wrong clock on the device does not matter. */
  limits?: SessionTimeLeft;
}

export interface SessionTimeLeft {
  /** Signed out after this many seconds without activity. */
  idleSeconds: number;
  idleLeft: number;
  /** Until they must sign in again, whatever they do. */
  maxLeft: number;
}

export interface SessionSecurity {
  mfaEnrolled: boolean;
  mfaRequired: boolean;
  /** Set when MFA is required but not set up: the date sign-in stops working without it. */
  mfaSetupBy: string | null;
  /** Personal landing page override (staff). */
  homeRoute: string | null;
}

/** What a sign-in proved, carried across refresh-token rotation. */
export interface SessionProof {
  mfaAt?: Date | null;
  stepUpAt?: Date | null;
  methods?: string[];
}

/** The clocks of one sign-in, carried across refresh-token rotation. */
interface Clocks {
  signedInAt: Date;
  lastActivityAt: Date | null;
}

export interface ActiveSession {
  id: string;
  userAgent: string | null;
  ip: string | null;
  signedInAt: string;
  lastUsedAt: string | null;
  current: boolean;
  methods: string[];
}

/** Five wrong step-up codes on one session ends it: a stolen session can't guess its way in. */
const STEP_UP_MAX_FAILURES = 5;

export interface IssuedSession {
  payload: SessionPayload;
  refreshToken: string;
  refreshExpiresAt: Date;
  sessionId: string;
}

/** The same token twice within this time is two tabs renewing together, not a copied token. */
const ROTATION_GRACE = sql`interval '20 seconds'`;

/** The database's clock: the limits are never measured with the clock of one server or of a device. */
const dbNow = sql<Date>`now()`.mapWith((v: string | Date) => new Date(v));

/**
 * Renewing and ending the sessions of one person take turns. Without this, a renewal under way while
 * they sign out (or are suspended) could add a session just after the others were ended.
 */
const takeTurn = (tx: Tx, principalId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`session:${principalId}`}, 0))`);

@Injectable()
export class SessionService {
  constructor(
    private readonly db: DatabaseService,
    private readonly mfa: MfaService,
  ) {}

  async issue(
    type: PrincipalType,
    principalId: string,
    tenantId: string | null,
    familyId: string = randomUUID(),
    proof: SessionProof = {},
  ): Promise<IssuedSession> {
    const made = await this.db.asSystem((tx) => this.insert(tx, type, principalId, tenantId, familyId, proof));
    return { ...made, payload: await this.buildPayload(type, principalId, tenantId, made.sessionId) };
  }

  private async insert(tx: Tx, type: PrincipalType, principalId: string, tenantId: string | null, familyId: string, proof: SessionProof, clocks?: Clocks): Promise<Omit<IssuedSession, 'payload'>> {
    const refreshToken = randomToken(32);
    const limit = limitFor(type);
    const refreshExpiresAt = limit
      ? new Date((clocks?.signedInAt.getTime() ?? Date.now()) + limit.maxMinutes * 60_000)
      : new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
    const store = currentStore();
    const [row] = await tx
      .insert(sessions)
      .values({
        principalType: type,
        principalId,
        tenantId,
        familyId,
        tokenHash: hashToken(refreshToken),
        expiresAt: refreshExpiresAt,
        userAgent: store?.userAgent?.slice(0, 255) ?? null,
        ip: store?.ip ?? null,
        mfaAt: proof.mfaAt ?? null,
        stepUpAt: proof.stepUpAt ?? null,
        authMethods: proof.methods ?? [],
        signedInAt: clocks?.signedInAt ?? sql`now()`,
        // Signing in is activity; renewing is not.
        lastActivityAt: clocks ? clocks.lastActivityAt : sql`now()`,
      })
      .returning({ id: sessions.id });
    return { refreshToken, refreshExpiresAt, sessionId: row.id };
  }

  /**
   * Rotates a refresh token. A token that was already rotated is accepted again only when
   *  - it was rotated seconds ago: two tabs renewed together, and both get a session; or
   *  - nothing issued since was ever used: the answer was lost on the way (dropped connection,
   *    phone asleep). What was issued then is cancelled.
   * Any other reuse means two holders of one sign-in, and ends all of it.
   * `site`: set when the page asking is on an ISP's own address. The cookie belongs to the API, so
   * without this check a page on one ISP's address could pick up a session of another ISP.
   */
  async refresh(refreshToken: string | undefined, site: { slug: string | null } | null = null): Promise<IssuedSession> {
    if (!refreshToken) throw unauthorized('No session', 'NO_REFRESH_TOKEN');
    const tokenHash = hashToken(refreshToken);
    const [s] = await this.db.asSystem((tx) => tx.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).limit(1));
    if (!s) throw unauthorized('Session not found', 'INVALID_REFRESH_TOKEN');
    if (site && !(await this.belongsTo(s.tenantId, site.slug))) throw unauthorized('Sign in on this address', 'WRONG_SITE');

    // The refusal is returned, not thrown, so that sessions ended here stay ended.
    const made = await this.db.asSystem(async (tx) => {
      await takeTurn(tx, s.principalId);
      const [now] = await tx
        .select({
          revokedAt: sessions.revokedAt,
          reason: sessions.revokedReason,
          at: dbNow,
          signedInAt: sessions.signedInAt,
          // Of the whole sign-in: another tab may have reported on a newer link.
          lastActivityAt: sql<Date | null>`(select max(f.last_activity_at) from sessions f where f.family_id = ${s.familyId})`.mapWith((v: string | Date) => new Date(v)),
          mfaAt: sessions.mfaAt,
          stepUpAt: sessions.stepUpAt,
          justNow: sql<boolean>`coalesce(${sessions.revokedAt} > now() - ${ROTATION_GRACE}, false)`,
          familyLive: sql<boolean>`exists (select 1 from sessions f where f.family_id = ${s.familyId} and f.revoked_at is null and f.expires_at > now())`,
          usedSince: sql<boolean>`exists (select 1 from sessions f where f.family_id = ${s.familyId} and f.id <> ${s.id} and f.last_used_at is not null and f.created_at >= (select t.revoked_at from sessions t where t.id = ${s.id}) - interval '1 second')`,
        })
        .from(sessions)
        .where(eq(sessions.id, s.id));
      const refuse = (message: string, code: string) => ({ refused: unauthorized(message, code) });
      if (!now) return refuse('Session not found', 'INVALID_REFRESH_TOKEN');
      const expired = s.expiresAt < new Date();
      if (now.revokedAt) {
        // Replaced a moment ago by another tab: the browser already has the newer cookie, so asking again works.
        if (now.reason === 'superseded' && now.justNow) return refuse('Session renewed elsewhere', 'REFRESH_RACE');
        const again = now.reason === 'rotated' && !expired && now.familyLive && (now.justNow || !now.usedSince);
        if (!again) {
          await this.endFamily(tx, s.familyId, 'reuse_detected');
          return refuse('Session expired', 'SESSION_REVOKED');
        }
      } else {
        if (expired) return refuse('Session expired', 'SESSION_EXPIRED');
        if (s.supportGrantId) return refuse('Support sessions cannot be renewed', 'SESSION_EXPIRED');
      }
      // A support session has already been refused above, so its grant plays no part here.
      const over = whyOver({ principalType: s.principalType, signedInAt: now.signedInAt, lastActivityAt: now.lastActivityAt, supportGrantId: null }, now.at);
      if (over) {
        await this.endFamily(tx, s.familyId, over === 'idle' ? 'idle' : 'max_age');
        return over === 'idle'
          ? refuse('You were signed out because you were away', 'SESSION_IDLE')
          : refuse('You have been signed in for a long time. Please sign in again.', 'SESSION_TOO_LONG');
      }
      const account = await this.accountState(tx, s.principalType, s.principalId);
      if (account === 'suspended') {
        await this.endFamily(tx, s.familyId, 'account_suspended');
        return refuse(BLOCKED_MESSAGE, 'ACCOUNT_SUSPENDED');
      }
      if (account === 'closed') {
        await this.endFamily(tx, s.familyId, 'account_disabled');
        return refuse('Account disabled', 'ACCOUNT_DISABLED');
      }

      if (!now.revokedAt) await tx.update(sessions).set({ revokedAt: sql`now()`, revokedReason: 'rotated', lastUsedAt: sql`now()` }).where(eq(sessions.id, s.id));
      // One live session per sign-in, except while two tabs renew together.
      if (!now.justNow) await this.endFamily(tx, s.familyId, 'superseded');
      return this.insert(tx, s.principalType, s.principalId, s.tenantId, s.familyId, { mfaAt: now.mfaAt, stepUpAt: now.stepUpAt, methods: s.authMethods }, { signedInAt: now.signedInAt, lastActivityAt: now.lastActivityAt });
    });
    if ('refused' in made) throw made.refused;
    return { ...made, payload: await this.buildPayload(s.principalType, s.principalId, s.tenantId, made.sessionId) };
  }

  /**
   * The web app says a person used it `agoSeconds` ago. Only this moves the clock: requests, live
   * updates and renewals come from untouched tabs too. The caller's session was checked by the
   * guard, so a sign-in that is already over cannot be brought back.
   */
  async reportActivity(sessionId: string, agoSeconds: number): Promise<SessionTimeLeft | null> {
    await this.db.asSystem(async (tx) => {
      const [s] = await tx.select({ principalId: sessions.principalId, familyId: sessions.familyId }).from(sessions).where(eq(sessions.id, sessionId));
      if (!s) return;
      // In turn with a renewal, which would otherwise carry over the older time.
      await takeTurn(tx, s.principalId);
      await tx
        .update(sessions)
        .set({ lastActivityAt: sql`greatest(${sessions.lastActivityAt}, now() - make_interval(secs => ${agoSeconds}))` })
        .where(and(eq(sessions.familyId, s.familyId), isNull(sessions.revokedAt)));
    });
    return this.timeLeft(sessionId);
  }

  /** Asking does not count as activity. It does start the clock of a sign-in from before the limits existed. */
  async checkTimeLeft(sessionId: string): Promise<SessionTimeLeft | null> {
    await this.db.asSystem((tx) => tx.update(sessions).set({ lastActivityAt: sql`now()` }).where(and(eq(sessions.id, sessionId), isNull(sessions.lastActivityAt))));
    return this.timeLeft(sessionId);
  }

  private async timeLeft(sessionId: string): Promise<SessionTimeLeft | null> {
    const [s] = await this.db.asSystem((tx) =>
      tx
        .select({ at: dbNow, principalType: sessions.principalType, signedInAt: sessions.signedInAt, lastActivityAt: sessions.lastActivityAt, supportGrantId: sessions.supportGrantId })
        .from(sessions)
        .where(eq(sessions.id, sessionId)),
    );
    const idleMinutes = s && !s.supportGrantId ? limitFor(s.principalType)?.idleMinutes : null;
    if (!s || !idleMinutes) return null;
    const left = timeLeft(s, s.at);
    return { idleSeconds: idleMinutes * 60, idleLeft: left.idle ?? idleMinutes * 60, maxLeft: left.max! };
  }

  /**
   * Of these open pages' sessions, the ones whose sign-in is over. Looks at the whole sign-in: a
   * page opened before a renewal still holds the older session.
   */
  async endedOf(sessionIds: string[]): Promise<Set<string>> {
    if (!sessionIds.length) return new Set();
    // `sessions.family_id` is written out: a column given by name loses its table here, and would match itself.
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({
          id: sessions.id,
          at: dbNow,
          principalType: sessions.principalType,
          signedInAt: sessions.signedInAt,
          supportGrantId: sessions.supportGrantId,
          lastActivityAt: sql<Date | null>`(select max(f.last_activity_at) from sessions f where f.family_id = sessions.family_id)`.mapWith((v: string | Date) => new Date(v)),
          live: sql<boolean>`exists (select 1 from sessions f where f.family_id = sessions.family_id and f.revoked_at is null and f.expires_at > now())`,
        })
        .from(sessions)
        .where(inArray(sessions.id, sessionIds)),
    );
    const open = new Set(rows.filter((r) => r.live && !whyOver(r, r.at)).map((r) => r.id));
    return new Set(sessionIds.filter((id) => !open.has(id)));
  }

  /** Whether this person may still have a session at all. */
  private async accountState(tx: Tx, type: PrincipalType, id: string): Promise<'open' | 'suspended' | 'closed'> {
    if (type === 'subscriber') {
      const [c] = await tx.select({ status: customers.status, suspensionReason: customers.suspensionReason }).from(customers).where(and(eq(customers.id, id), isNull(customers.deletedAt)));
      if (!c) return 'closed';
      return signInAccess(c) === 'blocked' ? 'suspended' : 'open';
    }
    const table = type === 'staff' ? staffUsers : type === 'reseller' ? resellers : platformUsers;
    const [u] = await tx.select({ status: table.status }).from(table).where(eq(table.id, id));
    return u?.status === 'active' ? 'open' : 'closed';
  }

  private async belongsTo(tenantId: string | null, slug: string | null): Promise<boolean> {
    if (!tenantId || !slug) return false;
    const [t] = await this.db.asSystem((tx) => tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId)).limit(1));
    return t?.slug === slug;
  }

  /** Signed-in devices: one row per sign-in (the live link of each rotation family). */
  async listActive(type: PrincipalType, principalId: string, currentSessionId?: string): Promise<ActiveSession[]> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({
          id: sessions.id,
          familyId: sessions.familyId,
          userAgent: sessions.userAgent,
          ip: sessions.ip,
          lastUsedAt: sessions.lastUsedAt,
          createdAt: sessions.createdAt,
          methods: sessions.authMethods,
          at: dbNow,
          principalType: sessions.principalType,
          supportGrantId: sessions.supportGrantId,
          startedAt: sessions.signedInAt,
          lastActivityAt: sessions.lastActivityAt,
          signedInAt: sql<Date>`(select min(f.created_at) from sessions f where f.family_id = sessions.family_id)`,
        })
        .from(sessions)
        .where(and(eq(sessions.principalType, type), eq(sessions.principalId, principalId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
        .orderBy(desc(sessions.createdAt))
        .limit(50),
    );
    // Over, but its browser has not come back to hear it.
    const open = rows.filter((r) => !whyOver({ ...r, signedInAt: r.startedAt }, r.at));
    // Two tabs that renewed together hold two links of one sign-in for a while: show it once.
    const current = open.find((r) => r.id === currentSessionId)?.familyId;
    const seen = new Set<string>();
    const devices = open.filter((r) => !seen.has(r.familyId) && seen.add(r.familyId));
    return devices.map((r) => ({
      id: r.familyId,
      userAgent: r.userAgent,
      ip: r.ip,
      signedInAt: new Date(r.signedInAt).toISOString(),
      // Customers' apps do not report activity: for them, the last renewal.
      lastUsedAt: ((limitFor(r.principalType)?.idleMinutes && r.lastActivityAt) || r.createdAt).toISOString(),
      current: r.familyId === current,
      methods: r.methods,
    }));
  }

  /** Ends one sign-in of this principal (by family id, as listActive returns it). */
  async revokeOwnFamily(type: PrincipalType, principalId: string, familyId: string, reason: string): Promise<boolean> {
    const rows = await this.db.asSystem(async (tx) => {
      await takeTurn(tx, principalId);
      return tx
        .update(sessions)
        .set({ revokedAt: new Date(), revokedReason: reason })
        .where(and(eq(sessions.familyId, familyId), eq(sessions.principalType, type), eq(sessions.principalId, principalId), isNull(sessions.revokedAt)))
        .returning({ id: sessions.id });
    });
    return rows.length > 0;
  }

  /** "Sign out everywhere else". */
  async revokeOthers(type: PrincipalType, principalId: string, currentSessionId: string, reason = 'signed_out_elsewhere'): Promise<number> {
    const [cur] = await this.db.asSystem((tx) => tx.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.id, currentSessionId)).limit(1));
    const rows = await this.db.asSystem(async (tx) => {
      await takeTurn(tx, principalId);
      return tx
        .update(sessions)
        .set({ revokedAt: new Date(), revokedReason: reason })
        .where(
          and(
            eq(sessions.principalType, type),
            eq(sessions.principalId, principalId),
            isNull(sessions.revokedAt),
            cur ? ne(sessions.familyId, cur.familyId) : undefined,
          ),
        )
        .returning({ familyId: sessions.familyId });
    });
    return new Set(rows.map((r) => r.familyId)).size;
  }

  async markStepUp(sessionId: string): Promise<void> {
    await this.db.asSystem((tx) =>
      tx.update(sessions).set({ stepUpAt: new Date(), stepUpFailures: 0, mfaAt: sql`coalesce(${sessions.mfaAt}, now())` }).where(eq(sessions.id, sessionId)),
    );
  }

  /** Counts a wrong step-up code; returns true when the session was ended for it. */
  async recordStepUpFailure(sessionId: string): Promise<boolean> {
    const [row] = await this.db.asSystem((tx) =>
      tx
        .update(sessions)
        .set({ stepUpFailures: sql`${sessions.stepUpFailures} + 1` })
        .where(eq(sessions.id, sessionId))
        .returning({ failures: sessions.stepUpFailures, familyId: sessions.familyId }),
    );
    if (row && row.failures >= STEP_UP_MAX_FAILURES) {
      await this.revokeFamily(row.familyId, 'step_up_failures');
      return true;
    }
    return false;
  }

  /** True when this principal has signed in before, but never from this browser. */
  async isNewDevice(type: PrincipalType, principalId: string, userAgent: string | null | undefined, exceptSessionId: string): Promise<boolean> {
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({
          total: sql<number>`count(*)::int`,
          same: sql<number>`count(*) filter (where ${sessions.userAgent} is not distinct from ${userAgent?.slice(0, 255) ?? null})::int`,
        })
        .from(sessions)
        .where(
          and(
            eq(sessions.principalType, type),
            eq(sessions.principalId, principalId),
            ne(sessions.id, exceptSessionId),
            gt(sessions.createdAt, sql`now() - interval '180 days'`),
          ),
        ),
    );
    return !!row && row.total > 0 && row.same === 0;
  }

  /** Returns false when the session belongs to another ISP than the page asking (see refresh). */
  async revokeByToken(refreshToken: string | undefined, site: { slug: string | null } | null = null): Promise<boolean> {
    if (!refreshToken) return true;
    const [s] = await this.db.asSystem((tx) =>
      tx.select({ familyId: sessions.familyId, tenantId: sessions.tenantId }).from(sessions).where(eq(sessions.tokenHash, hashToken(refreshToken))).limit(1),
    );
    if (s && site && !(await this.belongsTo(s.tenantId, site.slug))) return false;
    if (s) await this.revokeFamily(s.familyId, 'logout');
    return true;
  }

  async revokeSession(sessionId: string, reason = 'logout'): Promise<void> {
    const [s] = await this.db.asSystem((tx) =>
      tx.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1),
    );
    if (s) await this.revokeFamily(s.familyId, reason);
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    await this.db.asSystem(async (tx) => {
      const [s] = await tx.select({ principalId: sessions.principalId }).from(sessions).where(eq(sessions.familyId, familyId)).limit(1);
      if (!s) return;
      await takeTurn(tx, s.principalId);
      await this.endFamily(tx, familyId, reason);
    });
  }

  /** Call inside a turn (`takeTurn`). */
  private async endFamily(tx: Tx, familyId: string, reason: string): Promise<void> {
    await tx
      .update(sessions)
      .set({ revokedAt: sql`now()`, revokedReason: reason })
      .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
  }

  async revokeAllFor(type: PrincipalType, principalId: string, reason: string): Promise<void> {
    await this.db.asSystem(async (tx) => {
      await takeTurn(tx, principalId);
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revokedReason: reason })
        .where(and(eq(sessions.principalType, type), eq(sessions.principalId, principalId), isNull(sessions.revokedAt)));
    });
  }

  /** Session payload without minting a new token (GET /auth/me). */
  async describe(type: PrincipalType, principalId: string, tenantId: string | null): Promise<Omit<SessionPayload, 'accessToken' | 'expiresAt'>> {
    const p = await this.buildPayload(type, principalId, tenantId, null);
    const { accessToken: _a, expiresAt: _e, ...rest } = p;
    return rest;
  }

  private async buildPayload(type: PrincipalType, id: string, tenantId: string | null, sessionId: string | null): Promise<SessionPayload> {
    const payload = await this.payloadOf(type, id, tenantId, sessionId);
    const limits = sessionId ? await this.timeLeft(sessionId) : null;
    return limits ? { ...payload, limits } : payload;
  }

  private async payloadOf(type: PrincipalType, id: string, tenantId: string | null, sessionId: string | null): Promise<SessionPayload> {
    const access = sessionId ? signAccessToken({ sub: id, typ: type, tid: tenantId ?? undefined, sid: sessionId }) : null;
    const base = { accessToken: access?.token ?? '', expiresAt: access?.expiresAt.toISOString() ?? '' };

    if (type === 'platform_owner') {
      const [u] = await this.db.asSystem((tx) => tx.select().from(platformUsers).where(eq(platformUsers.id, id)).limit(1));
      if (!u) throw unauthorized();
      return {
        ...base,
        role: 'platform_owner',
        platformRole: u.role,
        user: { id: u.id, ispId: null, fullName: u.fullName, email: u.email, phone: '', accountNumber: '', status: 'active', createdAt: u.createdAt.toISOString() },
        tenant: null,
        permissions: [],
        staffRoles: [],
        security: await this.security({ type: 'platform_owner', id: u.id, tenantId: null }, u.mfaGraceUntil, null),
      };
    }

    const payload = await this.db.withTenant(tenantId!, async (tx): Promise<SessionPayload> => {
      const [t] = await tx
        .select({ id: tenants.id, slug: tenants.slug, name: tenants.name, status: tenants.status, closingAt: tenants.closingAt, closedAt: tenants.closedAt })
        .from(tenants)
        .where(eq(tenants.id, tenantId!))
        .limit(1);
      if (!t) throw unauthorized();

      if (type === 'staff') {
        const [u] = await tx.select().from(staffUsers).where(eq(staffUsers.id, id)).limit(1);
        if (!u) throw unauthorized();
        const roles = await tx
          .select({ id: staffRoles.id, name: staffRoles.name, slug: staffRoles.slug })
          .from(staffRoleAssignments)
          .innerJoin(staffRoles, eq(staffRoles.id, staffRoleAssignments.roleId))
          .where(eq(staffRoleAssignments.staffId, id));
        const perms = await tx
          .selectDistinct({ code: staffRolePermissions.permissionCode })
          .from(staffRoleAssignments)
          .innerJoin(staffRolePermissions, eq(staffRolePermissions.roleId, staffRoleAssignments.roleId))
          .where(eq(staffRoleAssignments.staffId, id));
        const shown = await shownCodes(tx, t.id, perms, (p) => p.code);
        return {
          ...base,
          role: 'staff',
          user: {
            id: u.id,
            ispId: t.id,
            fullName: u.fullName,
            email: u.email ?? '',
            phone: u.phone ?? '',
            accountNumber: '',
            status: u.status === 'active' ? 'active' : 'suspended',
            createdAt: u.createdAt.toISOString(),
          },
          tenant: t,
          permissions: [...withImpliedPermissions(shown.map((p) => p.code))].sort(),
          staffRoles: roles,
          // Filled in after this transaction (the MFA lookups use their own).
          security: { mfaEnrolled: false, mfaRequired: false, mfaSetupBy: u.mfaGraceUntil?.toISOString() ?? null, homeRoute: u.homeRoute },
        };
      }

      if (type === 'reseller') {
        const [r] = await tx.select().from(resellers).where(eq(resellers.id, id)).limit(1);
        if (!r) throw unauthorized();
        return {
          ...base,
          role: 'reseller',
          user: {
            id: r.id,
            ispId: t.id,
            fullName: r.name,
            email: r.email ?? '',
            phone: r.phone,
            // The paybill account their wallet top-ups go to.
            accountNumber: r.accountRef,
            status: r.status === 'active' ? 'active' : 'suspended',
            createdAt: r.createdAt.toISOString(),
          },
          tenant: t,
          permissions: [],
          staffRoles: [],
        };
      }

      const [c] = await tx.select().from(customers).where(eq(customers.id, id)).limit(1);
      if (!c) throw unauthorized();
      return {
        ...base,
        role: 'subscriber',
        user: {
          id: c.id,
          ispId: t.id,
          fullName: c.fullName,
          email: c.email ?? '',
          phone: c.phone,
          accountNumber: c.accountNumber,
          status: c.status,
          createdAt: c.createdAt.toISOString(),
        },
        tenant: t,
        permissions: [],
        staffRoles: [],
        mustChangePassword: c.mustChangePassword,
        payOnly: signInAccess(c) === 'pay_only',
      };
    });
    if (payload.role === 'staff' && payload.security) {
      const grace = payload.security.mfaSetupBy ? new Date(payload.security.mfaSetupBy) : null;
      payload.security = await this.security({ type: 'staff', id, tenantId: tenantId! }, grace, payload.security.homeRoute);
    }
    return payload;
  }

  private async security(who: { type: 'staff' | 'platform_owner'; id: string; tenantId: string | null }, graceUntil: Date | null, homeRoute: string | null): Promise<SessionSecurity> {
    const [mfaEnrolled, mfaRequired] = await Promise.all([this.mfa.isEnrolled(who), this.mfa.isRequired(who)]);
    return {
      mfaEnrolled,
      mfaRequired,
      mfaSetupBy: mfaRequired && !mfaEnrolled && graceUntil ? graceUntil.toISOString() : null,
      homeRoute,
    };
  }
}
