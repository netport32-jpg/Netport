import { Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { DatabaseService, type Tx } from '../../database/database.service';
import {
  authChallenges,
  DEFAULT_AUTH_SETTINGS,
  mfaFactors,
  mfaRecoveryCodes,
  staffRoleAssignments,
  staffRolePermissions,
  staffUsers,
  tenantSettings,
  type AuthChallengePurpose,
  type MfaPrincipalType,
} from '../../database/schema';
import { decryptSecret, encryptSecret, hashToken, randomToken } from '../../common/crypto';
import { badRequest, conflict, notFound, tooMany, unauthorized } from '../../common/errors';
import { LEGACY_PERMISSIONS, MFA_REQUIRED_PERMISSIONS } from '../../common/permissions';
import { base32Encode, generateTotpSecret, totpUri, verifyTotp } from './totp';
import { relyingPartyFor } from './relying-party';
import { randomBytes } from 'node:crypto';

export interface MfaSubject {
  type: MfaPrincipalType;
  id: string;
  tenantId: string | null;
}

export type MfaMethod = 'totp' | 'passkey' | 'recovery';

export type MfaProof =
  | { method: 'totp'; code: string }
  | { method: 'recovery'; code: string }
  | { method: 'passkey'; challengeId: string; response: AuthenticationResponseJSON };

export interface MfaStatus {
  enrolled: boolean;
  required: boolean;
  totp: number;
  passkeys: number;
  recoveryCodesLeft: number;
}

const CHALLENGE_MAX_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;
/** Grace for staff who must use MFA but haven't set it up (platform owners and ISP owners get none). */
export const MFA_GRACE_DAYS = 3;
const MAX_FACTORS = 10;

/** 10 chars of base32 (50 bits), shown as xxxxx-xxxxx. */
function newRecoveryCode(): string {
  const raw = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

function normaliseRecovery(code: string): string {
  return code.toLowerCase().replace(/[^a-z2-7]/g, '');
}

const b64url = {
  encode: (buf: Uint8Array) => Buffer.from(buf).toString('base64url'),
  decode: (s: string) => new Uint8Array(Buffer.from(s, 'base64url')),
};

@Injectable()
export class MfaService {
  constructor(private readonly db: DatabaseService) {}

  /** Tenant staff rows are RLS-scoped; platform owners' rows have no tenant. */
  private run<T>(tenantId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return tenantId ? this.db.withTenant(tenantId, fn) : this.db.asSystem(fn);
  }

  private owned(who: MfaSubject) {
    return and(eq(mfaFactors.principalType, who.type), eq(mfaFactors.principalId, who.id));
  }

  // ----------------------------------------------------------------- status & policy

  async status(who: MfaSubject): Promise<MfaStatus> {
    const [factors, recovery, required] = await Promise.all([
      this.run(who.tenantId, (tx) =>
        tx
          .select({ kind: mfaFactors.kind, n: sql<number>`count(*)::int` })
          .from(mfaFactors)
          .where(and(this.owned(who), isNotNull(mfaFactors.confirmedAt)))
          .groupBy(mfaFactors.kind),
      ),
      this.run(who.tenantId, (tx) =>
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(mfaRecoveryCodes)
          .where(and(eq(mfaRecoveryCodes.principalType, who.type), eq(mfaRecoveryCodes.principalId, who.id), isNull(mfaRecoveryCodes.usedAt))),
      ),
      this.isRequired(who),
    ]);
    const totp = factors.find((f) => f.kind === 'totp')?.n ?? 0;
    const passkeys = factors.find((f) => f.kind === 'passkey')?.n ?? 0;
    return { enrolled: totp + passkeys > 0, required, totp, passkeys, recoveryCodesLeft: recovery[0]?.n ?? 0 };
  }

  async isEnrolled(who: MfaSubject): Promise<boolean> {
    const [row] = await this.run(who.tenantId, (tx) =>
      tx.select({ id: mfaFactors.id }).from(mfaFactors).where(and(this.owned(who), isNotNull(mfaFactors.confirmedAt))).limit(1),
    );
    return !!row;
  }

  /**
   * MASTER_PLAN §7.3: mandatory for platform owners, ISP owners, anyone holding payments
   * approve/refund, settings, staff or roles management; and for all staff when the ISP says so.
   */
  async isRequired(who: MfaSubject): Promise<boolean> {
    if (who.type === 'platform_owner') return true;
    const tenantId = who.tenantId!;
    return this.db.withTenant(tenantId, async (tx) => {
      const [u] = await tx.select({ isOwner: staffUsers.isOwner }).from(staffUsers).where(eq(staffUsers.id, who.id)).limit(1);
      if (!u) return false;
      if (u.isOwner) return true;
      const [settings] = await tx.select({ auth: tenantSettings.auth }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)).limit(1);
      if ((settings?.auth ?? DEFAULT_AUTH_SETTINGS).staffMfa === 'all') return true;
      const [held] = await tx
        .select({ code: staffRolePermissions.permissionCode })
        .from(staffRoleAssignments)
        .innerJoin(staffRolePermissions, eq(staffRolePermissions.roleId, staffRoleAssignments.roleId))
        .where(and(eq(staffRoleAssignments.staffId, who.id), inArray(staffRolePermissions.permissionCode, [...MFA_REQUIRED_PERMISSIONS, ...Object.keys(LEGACY_PERMISSIONS)])))
        .limit(1);
      return !!held;
    });
  }

  /** ISP owners can do everything, so they set it up before they get in. */
  async isIspOwner(who: MfaSubject): Promise<boolean> {
    if (who.type !== 'staff') return false;
    const [u] = await this.db.withTenant(who.tenantId!, (tx) => tx.select({ isOwner: staffUsers.isOwner }).from(staffUsers).where(eq(staffUsers.id, who.id)).limit(1));
    return !!u?.isOwner;
  }

  async listFactors(who: MfaSubject) {
    const rows = await this.run(who.tenantId, (tx) =>
      tx
        .select({ id: mfaFactors.id, kind: mfaFactors.kind, label: mfaFactors.label, createdAt: mfaFactors.createdAt, lastUsedAt: mfaFactors.lastUsedAt })
        .from(mfaFactors)
        .where(and(this.owned(who), isNotNull(mfaFactors.confirmedAt)))
        .orderBy(mfaFactors.createdAt),
    );
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), lastUsedAt: r.lastUsedAt?.toISOString() ?? null }));
  }

  private async assertRoom(tx: Tx, who: MfaSubject) {
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(mfaFactors).where(and(this.owned(who), isNotNull(mfaFactors.confirmedAt)));
    if (n >= MAX_FACTORS) throw conflict('MFA_TOO_MANY', `You can keep up to ${MAX_FACTORS} sign-in methods`);
  }

  // ----------------------------------------------------------------- TOTP enrolment

  async startTotp(who: MfaSubject, account: string, issuer: string) {
    const secret = generateTotpSecret();
    const factor = await this.run(who.tenantId, async (tx) => {
      await this.assertRoom(tx, who);
      // One pending app at a time: a restarted setup replaces the abandoned one.
      await tx.delete(mfaFactors).where(and(this.owned(who), eq(mfaFactors.kind, 'totp'), isNull(mfaFactors.confirmedAt)));
      const [row] = await tx
        .insert(mfaFactors)
        .values({ tenantId: who.tenantId, principalType: who.type, principalId: who.id, kind: 'totp', label: 'Authenticator app', secretEnc: encryptSecret(secret, who.tenantId) })
        .returning({ id: mfaFactors.id });
      return row;
    });
    return { factorId: factor.id, secret, uri: totpUri({ issuer, account, secret }) };
  }

  /** Confirms the app with its first code. The first factor ever also returns recovery codes. */
  async confirmTotp(who: MfaSubject, factorId: string, code: string, label?: string): Promise<{ recoveryCodes: string[] | null }> {
    return this.run(who.tenantId, async (tx) => {
      const [f] = await tx
        .select()
        .from(mfaFactors)
        .where(and(eq(mfaFactors.id, factorId), this.owned(who), eq(mfaFactors.kind, 'totp'), isNull(mfaFactors.confirmedAt)))
        .for('update')
        .limit(1);
      if (!f?.secretEnc) throw notFound('Setup', 'MFA_SETUP_NOT_FOUND');
      if (Date.now() - f.createdAt.getTime() > 30 * 60_000) throw badRequest('MFA_SETUP_EXPIRED', 'This setup expired. Start again.');
      const step = verifyTotp(decryptSecret(f.secretEnc, who.tenantId), code, null);
      if (step === null) throw badRequest('MFA_CODE_INVALID', 'That code is not right. Check the time on your phone and try the newest code.');
      const first = !(await this.hasConfirmed(tx, who));
      await tx
        .update(mfaFactors)
        .set({ confirmedAt: new Date(), lastStep: step, lastUsedAt: new Date(), label: label?.trim() || f.label })
        .where(eq(mfaFactors.id, f.id));
      return { recoveryCodes: first ? await this.replaceRecoveryCodes(tx, who) : null };
    });
  }

  private async hasConfirmed(tx: Tx, who: MfaSubject) {
    const [row] = await tx.select({ id: mfaFactors.id }).from(mfaFactors).where(and(this.owned(who), isNotNull(mfaFactors.confirmedAt))).limit(1);
    return !!row;
  }

  // ----------------------------------------------------------------- passkeys

  async passkeyRegistrationOptions(who: MfaSubject, userName: string, displayName: string) {
    const rp = relyingPartyFor();
    const existing = await this.run(who.tenantId, (tx) =>
      tx
        .select({ credentialId: mfaFactors.credentialId, transports: mfaFactors.transports })
        .from(mfaFactors)
        .where(and(this.owned(who), eq(mfaFactors.kind, 'passkey'), eq(mfaFactors.rpId, rp.id))),
    );
    const options = await generateRegistrationOptions({
      rpName: rp.name,
      rpID: rp.id,
      userName,
      userDisplayName: displayName,
      // Stable per principal, not their email: a passkey manager groups by it.
      userID: new TextEncoder().encode(`${who.type}:${who.id}`),
      attestationType: 'none',
      excludeCredentials: existing.filter((e) => e.credentialId).map((e) => ({ id: e.credentialId!, transports: e.transports as AuthenticatorTransportFuture[] })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });
    const challengeId = await this.storeWebauthnChallenge(who, options.challenge, { for: 'register', rpId: rp.id, origin: rp.origin });
    return { challengeId, options };
  }

  async verifyPasskeyRegistration(who: MfaSubject, challengeId: string, response: RegistrationResponseJSON, label?: string) {
    const ch = await this.takeWebauthnChallenge(who, challengeId, 'register');
    const rp = { id: String(ch.data.rpId), origin: String(ch.data.origin) };
    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: ch.webauthnChallenge!,
        expectedOrigin: rp.origin,
        expectedRPID: rp.id,
        requireUserVerification: false,
      });
    } catch {
      throw badRequest('PASSKEY_INVALID', 'The passkey could not be verified. Try again.');
    }
    if (!verification.verified) throw badRequest('PASSKEY_INVALID', 'The passkey could not be verified. Try again.');
    const { credential } = verification.registrationInfo;
    return this.run(who.tenantId, async (tx) => {
      await this.assertRoom(tx, who);
      const first = !(await this.hasConfirmed(tx, who));
      try {
        await tx.insert(mfaFactors).values({
          tenantId: who.tenantId,
          principalType: who.type,
          principalId: who.id,
          kind: 'passkey',
          label: label?.trim().slice(0, 60) || 'Passkey',
          credentialId: credential.id,
          publicKey: b64url.encode(credential.publicKey),
          signCount: credential.counter,
          transports: credential.transports ?? [],
          rpId: rp.id,
          confirmedAt: new Date(),
        });
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw conflict('PASSKEY_EXISTS', 'This passkey is already registered');
        throw err;
      }
      return { recoveryCodes: first ? await this.replaceRecoveryCodes(tx, who) : null };
    });
  }

  /** Options for signing in / stepping up with a passkey; null when they have none for this site. */
  async passkeyAuthOptions(who: MfaSubject) {
    const rp = relyingPartyFor();
    const keys = await this.run(who.tenantId, (tx) =>
      tx
        .select({ credentialId: mfaFactors.credentialId, transports: mfaFactors.transports })
        .from(mfaFactors)
        .where(and(this.owned(who), eq(mfaFactors.kind, 'passkey'), eq(mfaFactors.rpId, rp.id), isNotNull(mfaFactors.confirmedAt))),
    );
    if (keys.length === 0) return null;
    const options = await generateAuthenticationOptions({
      rpID: rp.id,
      allowCredentials: keys.map((k) => ({ id: k.credentialId!, transports: k.transports as AuthenticatorTransportFuture[] })),
      userVerification: 'preferred',
    });
    const challengeId = await this.storeWebauthnChallenge(who, options.challenge, { for: 'authenticate', rpId: rp.id, origin: rp.origin });
    return { challengeId, options };
  }

  private async storeWebauthnChallenge(who: MfaSubject, challenge: string, data: Record<string, unknown>) {
    const [row] = await this.run(who.tenantId, async (tx) => {
      // Old abandoned ceremonies for this person are cleared as new ones start.
      await tx
        .delete(authChallenges)
        .where(and(eq(authChallenges.principalId, who.id), eq(authChallenges.purpose, 'webauthn'), lt(authChallenges.expiresAt, new Date())));
      return tx
        .insert(authChallenges)
        .values({
          tenantId: who.tenantId,
          principalType: who.type,
          principalId: who.id,
          purpose: 'webauthn',
          webauthnChallenge: challenge,
          data,
          expiresAt: new Date(Date.now() + 5 * 60_000),
        })
        .returning({ id: authChallenges.id });
    });
    return row.id;
  }

  private async takeWebauthnChallenge(who: MfaSubject, challengeId: string, kind: 'register' | 'authenticate') {
    const [ch] = await this.run(who.tenantId, (tx) =>
      tx
        .update(authChallenges)
        .set({ consumedAt: new Date() })
        .where(
          and(
            eq(authChallenges.id, challengeId),
            eq(authChallenges.principalId, who.id),
            eq(authChallenges.principalType, who.type),
            eq(authChallenges.purpose, 'webauthn'),
            isNull(authChallenges.consumedAt),
            gt(authChallenges.expiresAt, new Date()),
            sql`${authChallenges.data}->>'for' = ${kind}`,
          ),
        )
        .returning(),
    );
    if (!ch?.webauthnChallenge) throw badRequest('PASSKEY_EXPIRED', 'The passkey request expired. Try again.');
    return ch;
  }

  // ----------------------------------------------------------------- verification

  /** Checks a second factor. Throws MFA_INVALID; never says which part was wrong. */
  async verify(who: MfaSubject, proof: MfaProof): Promise<MfaMethod> {
    if (proof.method === 'totp') {
      const ok = await this.run(who.tenantId, async (tx) => {
        const factors = await tx
          .select()
          .from(mfaFactors)
          .where(and(this.owned(who), eq(mfaFactors.kind, 'totp'), isNotNull(mfaFactors.confirmedAt)))
          .for('update');
        for (const f of factors) {
          const step = verifyTotp(decryptSecret(f.secretEnc!, who.tenantId), proof.code, f.lastStep ?? null);
          if (step !== null) {
            await tx.update(mfaFactors).set({ lastStep: step, lastUsedAt: new Date() }).where(eq(mfaFactors.id, f.id));
            return true;
          }
        }
        return false;
      });
      if (!ok) throw unauthorized('That code is not right', 'MFA_INVALID');
      return 'totp';
    }

    if (proof.method === 'recovery') {
      const hash = hashToken(normaliseRecovery(proof.code));
      const [used] = await this.run(who.tenantId, (tx) =>
        tx
          .update(mfaRecoveryCodes)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(mfaRecoveryCodes.principalType, who.type),
              eq(mfaRecoveryCodes.principalId, who.id),
              eq(mfaRecoveryCodes.codeHash, hash),
              isNull(mfaRecoveryCodes.usedAt),
            ),
          )
          .returning({ id: mfaRecoveryCodes.id }),
      );
      if (!used) throw unauthorized('That recovery code is not right or was already used', 'MFA_INVALID');
      return 'recovery';
    }

    const ch = await this.takeWebauthnChallenge(who, proof.challengeId, 'authenticate');
    const [factor] = await this.run(who.tenantId, (tx) =>
      tx
        .select()
        .from(mfaFactors)
        .where(and(this.owned(who), eq(mfaFactors.kind, 'passkey'), eq(mfaFactors.credentialId, proof.response.id), isNotNull(mfaFactors.confirmedAt)))
        .limit(1),
    );
    if (!factor?.publicKey) throw unauthorized('That passkey is not registered to this account', 'MFA_INVALID');
    let result: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
    try {
      result = await verifyAuthenticationResponse({
        response: proof.response,
        expectedChallenge: ch.webauthnChallenge!,
        expectedOrigin: String(ch.data.origin),
        expectedRPID: String(ch.data.rpId),
        credential: {
          id: factor.credentialId!,
          publicKey: b64url.decode(factor.publicKey),
          counter: factor.signCount,
          transports: factor.transports as AuthenticatorTransportFuture[],
        },
        requireUserVerification: false,
      });
    } catch {
      throw unauthorized('The passkey could not be verified', 'MFA_INVALID');
    }
    if (!result.verified) throw unauthorized('The passkey could not be verified', 'MFA_INVALID');
    await this.run(who.tenantId, (tx) =>
      tx.update(mfaFactors).set({ signCount: result.authenticationInfo.newCounter, lastUsedAt: new Date() }).where(eq(mfaFactors.id, factor.id)),
    );
    return 'passkey';
  }

  // ----------------------------------------------------------------- management

  async renameFactor(who: MfaSubject, factorId: string, label: string) {
    const [row] = await this.run(who.tenantId, (tx) =>
      tx.update(mfaFactors).set({ label: label.trim().slice(0, 60) }).where(and(eq(mfaFactors.id, factorId), this.owned(who))).returning({ id: mfaFactors.id }),
    );
    if (!row) throw notFound('Sign-in method', 'MFA_FACTOR_NOT_FOUND');
  }

  /** Removing the last factor is refused while MFA is mandatory for them. */
  async removeFactor(who: MfaSubject, factorId: string) {
    const required = await this.isRequired(who);
    await this.run(who.tenantId, async (tx) => {
      const factors = await tx
        .select({ id: mfaFactors.id })
        .from(mfaFactors)
        .where(and(this.owned(who), isNotNull(mfaFactors.confirmedAt)))
        .for('update');
      if (!factors.some((f) => f.id === factorId)) throw notFound('Sign-in method', 'MFA_FACTOR_NOT_FOUND');
      if (factors.length === 1 && required) {
        throw conflict('MFA_REQUIRED', 'Two-step sign-in is required for your role. Add another method before removing this one.');
      }
      await tx.delete(mfaFactors).where(eq(mfaFactors.id, factorId));
      if (factors.length === 1) {
        await tx.delete(mfaRecoveryCodes).where(and(eq(mfaRecoveryCodes.principalType, who.type), eq(mfaRecoveryCodes.principalId, who.id)));
      }
    });
  }

  async regenerateRecoveryCodes(who: MfaSubject): Promise<string[]> {
    return this.run(who.tenantId, async (tx) => {
      if (!(await this.hasConfirmed(tx, who))) throw conflict('MFA_NOT_ENROLLED', 'Set up an authenticator app or passkey first');
      return this.replaceRecoveryCodes(tx, who);
    });
  }

  private async replaceRecoveryCodes(tx: Tx, who: MfaSubject): Promise<string[]> {
    await tx.delete(mfaRecoveryCodes).where(and(eq(mfaRecoveryCodes.principalType, who.type), eq(mfaRecoveryCodes.principalId, who.id)));
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await tx.insert(mfaRecoveryCodes).values(
      codes.map((c) => ({ tenantId: who.tenantId, principalType: who.type, principalId: who.id, codeHash: hashToken(normaliseRecovery(c)) })),
    );
    return codes;
  }

  /** Staff offboarding / admin reset: drop every factor so they enrol again. */
  async resetFor(who: MfaSubject) {
    await this.run(who.tenantId, async (tx) => {
      await tx.delete(mfaFactors).where(this.owned(who));
      await tx.delete(mfaRecoveryCodes).where(and(eq(mfaRecoveryCodes.principalType, who.type), eq(mfaRecoveryCodes.principalId, who.id)));
    });
  }

  // ----------------------------------------------------------------- sign-in challenges

  /** A pending sign-in step, handed to the browser as an opaque single-use token. */
  async createChallenge(who: MfaSubject, purpose: AuthChallengePurpose, data: Record<string, unknown> = {}, ttlSeconds = 300): Promise<string> {
    const token = randomToken(32);
    await this.db.asSystem((tx) =>
      tx.insert(authChallenges).values({
        tenantId: who.tenantId,
        principalType: who.type,
        principalId: who.id,
        purpose,
        tokenHash: hashToken(token),
        data,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      }),
    );
    return token;
  }

  /** Looks up a live challenge. Pre-authentication, so it runs as system (the token is the key). */
  async getChallenge(token: string, purpose: AuthChallengePurpose) {
    const [ch] = await this.db.asSystem((tx) => tx.select().from(authChallenges).where(this.liveChallenge(token, purpose)).limit(1));
    if (!ch) throw unauthorized('This sign-in expired. Start again.', 'CHALLENGE_EXPIRED');
    if (ch.attempts >= CHALLENGE_MAX_ATTEMPTS) throw tooMany('Too many attempts. Start the sign-in again.', 60);
    return { ...ch, subject: { type: ch.principalType, id: ch.principalId, tenantId: ch.tenantId } };
  }

  private liveChallenge(token: string, purpose: AuthChallengePurpose) {
    return and(eq(authChallenges.tokenHash, hashToken(token)), eq(authChallenges.purpose, purpose), isNull(authChallenges.consumedAt), gt(authChallenges.expiresAt, new Date()));
  }

  /** Like getChallenge, but uses up one attempt first, so guesses sent together each count. */
  async attemptChallenge(token: string, purpose: AuthChallengePurpose) {
    const [ch] = await this.db.asSystem((tx) =>
      tx
        .update(authChallenges)
        .set({ attempts: sql`${authChallenges.attempts} + 1` })
        .where(and(this.liveChallenge(token, purpose), lt(authChallenges.attempts, CHALLENGE_MAX_ATTEMPTS)))
        .returning(),
    );
    if (!ch) return this.getChallenge(token, purpose);
    return { ...ch, subject: { type: ch.principalType, id: ch.principalId, tenantId: ch.tenantId } };
  }

  /** Single use: returns false if another request already consumed it. */
  async consumeChallenge(id: string): Promise<boolean> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .update(authChallenges)
        .set({ consumedAt: new Date() })
        .where(and(eq(authChallenges.id, id), isNull(authChallenges.consumedAt)))
        .returning({ id: authChallenges.id }),
    );
    return rows.length > 0;
  }

  /** Retention: half-finished sign-ins and passkey ceremonies are useless after they expire. */
  async purgeExpiredChallenges(): Promise<{ purged: number }> {
    const rows = await this.db.asSystem((tx) =>
      tx.delete(authChallenges).where(lt(authChallenges.expiresAt, new Date(Date.now() - 3_600_000))).returning({ id: authChallenges.id }),
    );
    return { purged: rows.length };
  }
}
