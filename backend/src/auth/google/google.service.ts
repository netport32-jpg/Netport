import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { corsOriginCheck } from '../../app.setup';
import { AuditService } from '../../audit/audit.service';
import { currentStore } from '../../common/context';
import { decryptSecret, encryptSecret, hashToken, randomToken, safeEqualHex } from '../../common/crypto';
import { badRequest, conflict, forbidden, isUniqueViolation, notFound } from '../../common/errors';
import type { StaffPrincipal } from '../../common/principal';
import { assertStepUp } from '../../common/step-up';
import { env } from '../../config/env';
import { DatabaseService, type Tx } from '../../database/database.service';
import { externalIdentities, googleSignIns, invites, staffUsers } from '../../database/schema';
import { MessagingService } from '../../messaging/messaging.service';
import { TenantResolver } from '../../tenancy/tenant-resolver.service';
import { MfaService } from '../mfa/mfa.service';
import { verifyPassword } from '../passwords';
import { SignInService, type SignInOutcome } from '../sign-in.service';
import { GoogleClient, type GoogleAccount } from './google.client';

const TRIP_MINUTES = 10;
/** The page finishes as soon as it loads; a code found later in a history is useless. */
const CODE_MINUTES = 2;

type Trip = typeof googleSignIns.$inferSelect;
export interface StartInput {
  /** Hash of a secret the page keeps: only that page can finish what it started. */
  pageHash: string;
  tenantSlug?: string;
  inviteToken?: string;
}

const expired = () => badRequest('GOOGLE_EXPIRED', 'This Google sign-in has expired. Please try again.');

/**
 * Continue with Google, for ISP staff only.
 *
 * start (page) -> go (our cookie, then Google) -> callback (we check Google's answer) -> finish (page).
 * The address bar only ever carries one-time codes, and each step is tied to the one before it:
 * the page by a secret it keeps, the browser by a cookie on the API's address. So a link made by
 * someone else can neither sign anyone in nor connect anything.
 */
@Injectable()
export class GoogleService {
  private readonly logger = new Logger(GoogleService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly google: GoogleClient,
    private readonly signIn: SignInService,
    private readonly mfa: MfaService,
    private readonly tenants: TenantResolver,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
  ) {}

  get enabled(): boolean {
    return this.google.enabled;
  }

  // ----------------------------------------------------------------- start

  async startSignIn(input: StartInput): Promise<{ url: string }> {
    const { origin, slug } = await this.place();
    const named = slug ?? input.tenantSlug;
    const tenant = named ? await this.tenants.bySlug(named) : null;
    if (named && !tenant) throw badRequest('TENANT_NOT_FOUND', 'No ISP workspace with that ID');

    if (!input.inviteToken) return this.start({ purpose: 'sign_in', origin, onlyWorkspaceId: tenant?.id ?? null, pageHash: input.pageHash });
    const [inv] = await this.db.asSystem((tx) =>
      tx
        .select({ id: invites.id, tenantId: invites.tenantId })
        .from(invites)
        .where(and(eq(invites.tokenHash, hashToken(input.inviteToken!)), eq(invites.principalType, 'staff'), isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, new Date()))),
    );
    if (!inv || (slug && inv.tenantId !== tenant?.id)) throw badRequest('INVITE_INVALID', 'This invitation link is invalid or has expired');
    return this.start({ purpose: 'invite', origin, onlyWorkspaceId: inv.tenantId, inviteId: inv.id, pageHash: input.pageHash });
  }

  /** Connecting opens a second way in, so the person confirms who they are first. */
  async startConnect(p: StaffPrincipal, input: { pageHash: string; password?: string }): Promise<{ url: string }> {
    this.assertOn();
    await this.confirmIdentity(p, input.password);
    const { origin, slug } = await this.place();
    if (slug && (await this.tenants.bySlug(slug))?.id !== p.tenantId) throw forbidden('Open this page from your own ISP address', 'WRONG_SITE');
    if (await this.identityOf(p)) throw conflict('GOOGLE_ALREADY_CONNECTED', 'You already have a Google account connected. Disconnect it first.');
    return this.start({ purpose: 'connect', origin, onlyWorkspaceId: p.tenantId, accountId: p.id, pageHash: input.pageHash });
  }

  private async start(row: Pick<typeof googleSignIns.$inferInsert, 'purpose' | 'origin' | 'onlyWorkspaceId' | 'accountId' | 'inviteId' | 'pageHash'>): Promise<{ url: string }> {
    const ticket = randomToken(32);
    await this.db.asSystem(async (tx) => {
      await tx.delete(googleSignIns).where(lt(googleSignIns.expiresAt, sql`now() - interval '1 day'`));
      await tx.insert(googleSignIns).values({ ...row, ticketHash: hashToken(ticket), expiresAt: new Date(Date.now() + TRIP_MINUTES * 60_000) });
    });
    return { url: `${env.API_PUBLIC_URL.replace(/\/$/, '')}/auth/google/go?token=${ticket}` };
  }

  /** The web address asking, and the one ISP it belongs to (none on NetPort's own). Nothing else is ever returned to. */
  private async place(): Promise<{ origin: string; slug: string | null }> {
    this.assertOn();
    const origin = currentStore()?.origin;
    if (!origin || !corsOriginCheck(origin)) throw badRequest('GOOGLE_ORIGIN', 'Open the sign-in page in your browser and try again');
    const site = await this.tenants.slugOfOrigin(origin);
    if (site && !site.slug) throw badRequest('GOOGLE_ORIGIN', 'Open the sign-in page in your browser and try again');
    return { origin, slug: site?.slug ?? null };
  }

  private assertOn() {
    if (!this.google.enabled) throw notFound('Google sign-in', 'GOOGLE_OFF');
  }

  // ----------------------------------------------------------------- to Google and back

  /** Ties the trip to this browser and sends it to Google. Returns where to go next. */
  async go(ticket: string, browserKey: string): Promise<string> {
    if (!this.google.enabled) return this.failed(null, 'off');
    const [state, nonce, pkce] = [`1${randomToken(32)}`, randomToken(32), randomToken(48)]; // the 1 makes sure logs see it as a token
    const [trip] = await this.db.asSystem((tx) =>
      tx
        .update(googleSignIns)
        .set({ openedAt: sql`now()`, browserHash: hashToken(browserKey), stateHash: hashToken(state), nonce, pkceEnc: encryptSecret(pkce) })
        .where(and(eq(googleSignIns.ticketHash, hashToken(ticket)), isNull(googleSignIns.openedAt), gt(googleSignIns.expiresAt, sql`now()`)))
        .returning(),
    );
    return trip ? this.google.authorizeUrl({ state, nonce, pkceVerifier: pkce }) : this.failed(null, 'expired');
  }

  /** Google's answer. Every fault ends on a page of ours that says what to do. */
  async returned(q: { state?: string; code?: string; error?: string }, browserKey: string | undefined): Promise<string> {
    if (!this.google.enabled) return this.failed(null, 'off');
    const [trip] = q.state
      ? await this.db.asSystem((tx) => tx.select().from(googleSignIns).where(and(eq(googleSignIns.stateHash, hashToken(q.state!)), isNull(googleSignIns.returnedAt), gt(googleSignIns.expiresAt, sql`now()`))))
      : [];
    // Another browser's answer does not use up the trip: its owner may still be on the way.
    if (!trip || !browserKey || !trip.browserHash || !safeEqualHex(trip.browserHash, hashToken(browserKey))) return this.failed(null, 'expired');
    const [mine] = await this.db.asSystem((tx) =>
      tx.update(googleSignIns).set({ returnedAt: sql`now()` }).where(and(eq(googleSignIns.id, trip.id), isNull(googleSignIns.returnedAt))).returning({ id: googleSignIns.id }),
    );
    if (!mine) return this.failed(null, 'expired');
    if (q.error || !q.code) return this.failed(trip, q.error === 'access_denied' ? 'cancelled' : 'failed');

    let who: GoogleAccount;
    try {
      who = await this.google.exchange(q.code, decryptSecret(trip.pkceEnc!), trip.nonce!);
    } catch (err) {
      this.logger.warn({ reason: (err as Error).message }, 'Google sign-in refused');
      await this.audit.record({ action: 'security.google_refused', targetType: 'staff_user', targetId: trip.accountId ?? undefined, tenantId: trip.onlyWorkspaceId, scope: trip.onlyWorkspaceId ? 'tenant' : 'platform', metadata: { purpose: trip.purpose } });
      return this.failed(trip, 'failed');
    }
    const code = randomToken(32);
    await this.db.asSystem((tx) =>
      tx
        .update(googleSignIns)
        .set({ ...who, codeHash: hashToken(code), nonce: null, pkceEnc: null, expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) })
        .where(eq(googleSignIns.id, trip.id)),
    );
    return this.page(trip, `code=${code}`);
  }

  private failed(trip: Trip | null, error: 'off' | 'expired' | 'cancelled' | 'failed') {
    return this.page(trip, `error=${error}`);
  }

  /** After the #, which browsers do not send to servers or put in the Referer. */
  private page(trip: Trip | null, result: string) {
    // Checked again: an ISP's own address may have been removed in the meantime.
    const origin = trip && corsOriginCheck(trip.origin) ? trip.origin : env.PUBLIC_APP_URL.replace(/\/$/, '');
    return `${origin}/auth/google#${result}`;
  }

  // ----------------------------------------------------------------- finish

  async finishSignIn(code: string, pageSecret: string): Promise<SignInOutcome> {
    const trip = await this.take(code, pageSecret, ['sign_in', 'invite']);
    return trip.purpose === 'invite' ? this.acceptInvite(trip) : this.open(trip);
  }

  /** One use, by the page that started it, on the address it started on. */
  private async take(code: string, pageSecret: string, purposes: Trip['purpose'][], accountId?: string): Promise<Trip & GoogleAccount> {
    const { origin } = await this.place();
    const [trip] = await this.db.asSystem((tx) =>
      tx
        .update(googleSignIns)
        .set({ finishedAt: sql`now()` })
        .where(
          and(
            eq(googleSignIns.codeHash, hashToken(code)),
            eq(googleSignIns.pageHash, hashToken(pageSecret)),
            eq(googleSignIns.origin, origin),
            accountId ? eq(googleSignIns.accountId, accountId) : isNull(googleSignIns.accountId),
            isNotNull(googleSignIns.subject),
            isNull(googleSignIns.finishedAt),
            gt(googleSignIns.expiresAt, sql`now()`),
          ),
        )
        .returning(),
    );
    if (!trip || !purposes.includes(trip.purpose)) throw expired();
    return trip as Trip & GoogleAccount;
  }

  /** Only accounts connected before: never found, joined or created by email. */
  private async open(trip: Trip & GoogleAccount): Promise<SignInOutcome> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .update(externalIdentities)
        .set({ lastUsedAt: sql`now()` })
        .where(and(eq(externalIdentities.provider, 'google'), eq(externalIdentities.subject, trip.subject), trip.onlyWorkspaceId ? eq(externalIdentities.tenantId, trip.onlyWorkspaceId) : undefined))
        .returning({ accountId: externalIdentities.accountId }),
    );
    const outcome = await this.signIn.staffWithGoogle(rows.map((r) => r.accountId));
    if (outcome) return outcome;
    await this.audit.record({
      action: 'security.login_failed',
      targetType: 'staff_user',
      tenantId: trip.onlyWorkspaceId,
      scope: trip.onlyWorkspaceId ? 'tenant' : 'platform',
      metadata: { method: 'google', unknownUser: true },
    });
    throw forbidden('This Google account is not connected to a staff account here. Sign in with your email and password, then connect Google under Sign-in & security.', 'GOOGLE_NOT_CONNECTED');
  }

  private async acceptInvite(trip: Trip & GoogleAccount): Promise<SignInOutcome> {
    const inv = await this.db.asSystem(async (tx) => {
      const [i] = await tx
        .select()
        .from(invites)
        .where(and(eq(invites.id, trip.inviteId!), isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, sql`now()`)))
        .for('update');
      if (!i?.tenantId) throw badRequest('INVITE_INVALID', 'This invitation link is invalid or has expired');
      // Refused before anything is used up: they can go back and choose the right account, or a password.
      if (!trip.emailVerified || i.email.toLowerCase() !== trip.email) {
        throw forbidden(`This invitation is for ${i.email}. Choose that Google account, or set a password instead.`, 'GOOGLE_EMAIL_MISMATCH');
      }
      await tx.update(invites).set({ usedAt: sql`now()` }).where(eq(invites.id, i.id));
      const [u] = await tx
        .update(staffUsers)
        .set({ status: 'active', emailVerifiedAt: new Date() })
        .where(and(eq(staffUsers.id, i.principalId), eq(staffUsers.tenantId, i.tenantId), ne(staffUsers.status, 'suspended')))
        .returning({ id: staffUsers.id });
      if (!u) throw badRequest('INVITE_INVALID', 'This invitation is no longer valid');
      await this.add(tx, i.tenantId, u.id, trip);
      return { staffId: u.id, tenantId: i.tenantId };
    });
    for (const action of ['invite.accept', 'security.google_connected']) {
      await this.audit.record({ action, targetType: 'staff_user', targetId: inv.staffId, tenantId: inv.tenantId, scope: 'tenant', metadata: { method: 'google' } });
    }
    return this.signIn.afterInvite({ type: 'staff', id: inv.staffId, tenantId: inv.tenantId }, 'google');
  }

  async finishConnect(p: StaffPrincipal, code: string, pageSecret: string) {
    const trip = await this.take(code, pageSecret, ['connect'], p.id);
    await this.db.withTenant(p.tenantId, (tx) => this.add(tx, p.tenantId, p.id, trip));
    await this.record(p, 'security.google_connected');
    await this.messaging
      .queueEmail(
        {
          to: p.email,
          subject: 'A Google account was connected to your NetPort account',
          text:
            `The Google account ${trip.email} can now be used to sign in to your NetPort account.\n\n` +
            `If this was you, there's nothing to do.\n\nIf it wasn't, sign in, open Sign-in & security, disconnect it, change your password and sign out every other device.`,
        },
        `google-connected:${trip.id}`,
        { tenantId: p.tenantId, messageClass: 'staff', brand: 'netport', urgent: true },
      )
      .catch((err: unknown) => this.logger.warn({ err }, 'Google-connected notice failed'));
    return this.overview(p);
  }

  private async add(tx: Tx, tenantId: string, staffId: string, who: GoogleAccount): Promise<void> {
    try {
      // A savepoint, so that a refusal can be answered with a question to the same database connection.
      await tx.transaction((t) =>
        t.insert(externalIdentities).values({ tenantId, accountType: 'staff', accountId: staffId, provider: 'google', subject: who.subject, email: who.email, emailVerified: who.emailVerified, lastUsedAt: new Date() }),
      );
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [own] = await tx.select({ id: externalIdentities.id }).from(externalIdentities).where(eq(externalIdentities.accountId, staffId));
      throw own
        ? conflict('GOOGLE_ALREADY_CONNECTED', 'You already have a Google account connected. Disconnect it first.')
        : conflict('GOOGLE_TAKEN', 'This Google account is already connected to another person in this ISP.');
    }
  }

  // ----------------------------------------------------------------- settings

  async overview(p: StaffPrincipal) {
    const [identity, hasPassword] = await Promise.all([this.identityOf(p), this.passwordHash(p).then((h) => !!h)]);
    return {
      enabled: this.google.enabled,
      hasPassword,
      connected: identity ? { email: identity.email, connectedAt: identity.connectedAt.toISOString(), lastUsedAt: identity.lastUsedAt?.toISOString() ?? null } : null,
    };
  }

  async disconnect(p: StaffPrincipal, password?: string) {
    if (!(await this.identityOf(p))) throw notFound('Google account', 'GOOGLE_NOT_CONNECTED');
    // Their only way in. A passkey or an app is a second step, not a way in by itself.
    if (!(await this.passwordHash(p))) throw conflict('GOOGLE_ONLY_WAY_IN', 'Set a password first, or you could not sign in again.');
    await this.confirmIdentity(p, password);
    await this.db.withTenant(p.tenantId, (tx) => tx.delete(externalIdentities).where(and(eq(externalIdentities.accountId, p.id), eq(externalIdentities.provider, 'google'))));
    await this.record(p, 'security.google_disconnected');
    return this.overview(p);
  }

  /** The second step within the last five minutes; for people without one, their password. */
  private async confirmIdentity(p: StaffPrincipal, password?: string): Promise<void> {
    if (await this.mfa.isEnrolled({ type: 'staff', id: p.id, tenantId: p.tenantId })) return assertStepUp(p);
    if (!password) throw badRequest('PASSWORD_REQUIRED', 'Enter your password to continue');
    if (!(await verifyPassword(await this.passwordHash(p), password))) throw badRequest('INVALID_CREDENTIALS', 'Password is incorrect');
  }

  private async passwordHash(p: StaffPrincipal): Promise<string | null> {
    const [u] = await this.db.withTenant(p.tenantId, (tx) => tx.select({ hash: staffUsers.passwordHash }).from(staffUsers).where(eq(staffUsers.id, p.id)));
    return u?.hash ?? null;
  }

  private async identityOf(p: StaffPrincipal) {
    const [row] = await this.db.withTenant(p.tenantId, (tx) => tx.select().from(externalIdentities).where(and(eq(externalIdentities.accountId, p.id), eq(externalIdentities.provider, 'google'))));
    return row ?? null;
  }

  private record(p: StaffPrincipal, action: string) {
    return this.audit.record({ action, targetType: 'staff_user', targetId: p.id, tenantId: p.tenantId, scope: 'tenant' });
  }
}
