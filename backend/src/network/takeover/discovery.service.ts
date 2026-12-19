import { EntitlementsService } from '../../entitlements/entitlements.service';
import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../../database/database.service';
import { customers, nasDevices, plans, routerDiscoveries, routerDiscoveryParts, serviceAccounts, subscriptions } from '../../database/schema';
import { decryptSecret, encryptSecret, hashToken, randomToken } from '../../common/crypto';
import { badRequest, conflict, gone, notFound, unauthorized, unprocessable } from '../../common/errors';
import { normalizeKePhone } from '../../common/zod.pipe';
import { env } from '../../config/env';
import { BillingService } from '../../billing/billing.service';
import { buildCutoverPlan } from './cutover-plan';
import { buildDiscoveryReport, pppPasswords, type DiscoveryReport } from './discovery-report';
import { DISCOVERY_CHUNK_BYTES, DISCOVERY_MAX_BYTES, generateDiscoveryScript } from './discovery-script';

const TOKEN_TTL_MS = 30 * 60_000;
/** The raw export (all PPP passwords) is kept this long for re-imports, then purged. */
export const DISCOVERY_RAW_RETENTION_DAYS = 7;

export interface ImportInput {
  nasId?: string;
  /** Router profile name → NetPort plan (create missing plans first via POST /plans). */
  profiles: { profile: string; planId: string }[];
  users: { username: string; phone: string; fullName?: string }[];
  /** Keep imported subscribers online until this Nairobi date (inclusive); null = they pay first. */
  serviceUntil?: string | null;
}

export interface ImportSummary {
  created: number;
  linkedExisting: number;
  skippedExisting: number;
  errors: { username: string; message: string }[];
}

type DiscoveryRow = typeof routerDiscoveries.$inferSelect;

/** Read-only router discovery → report → import (MASTER_PLAN §29 steps 1–2). */
@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** NetPort's own hosts/IPs: never reported as "another billing system". */
  private ourHosts(): string[] {
    const hosts = [env.API_PUBLIC_URL, env.PORTAL_PUBLIC_URL ?? env.PUBLIC_APP_URL].map((u) => new URL(u).hostname);
    for (const h of env.ROUTER_HUBS) hosts.push(h.host, h.tunnelIp);
    return hosts;
  }

  async create(tenantId: string, staffId: string, input: { nasId?: string | null }) {
    const token = randomToken(24);
    const row = await this.db.tx(async (tx) => {
      if (input.nasId) {
        const [nas] = await tx.select({ id: nasDevices.id }).from(nasDevices).where(eq(nasDevices.id, input.nasId));
        if (!nas) throw notFound('Router', 'NAS_NOT_FOUND');
      }
      const [d] = await tx
        .insert(routerDiscoveries)
        .values({ tenantId, nasId: input.nasId ?? null, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + TOKEN_TTL_MS), createdById: staffId })
        .returning();
      return d;
    });
    const url = `${env.API_PUBLIC_URL.replace(/\/$/, '')}/r/d/${token}.rsc`;
    return {
      discovery: this.toDto(row),
      command: `/tool fetch url="${url}" dst-path=np-d.rsc; :delay 1s; /import np-d.rsc; /file remove np-d.rsc`,
      expiresAt: row.expiresAt.toISOString(),
    };
  }

  /** Router-side lookups run as system: the token is the credential and names the tenant. */
  private async byToken(token: string): Promise<DiscoveryRow> {
    const [d] = await this.db.asSystem((tx) => tx.select().from(routerDiscoveries).where(eq(routerDiscoveries.tokenHash, hashToken(token))));
    if (!d) throw unauthorized();
    if (d.expiresAt < new Date() && d.status !== 'receiving') throw gone('This discovery link has expired. Create a new one in the dashboard.', 'DISCOVERY_EXPIRED');
    return d;
  }

  /** Single download of the script. */
  async renderScript(token: string): Promise<string> {
    const d = await this.byToken(token);
    if (d.fetchedAt || d.status !== 'pending') throw gone('This discovery link was already used. Create a new one in the dashboard.', 'DISCOVERY_USED');
    await this.db.withTenant(d.tenantId, (tx) => tx.update(routerDiscoveries).set({ fetchedAt: new Date() }).where(and(eq(routerDiscoveries.id, d.id), isNull(routerDiscoveries.fetchedAt))));
    return generateDiscoveryScript({ apiUrl: env.API_PUBLIC_URL, token });
  }

  async receivePart(token: string, part: number, totalBytes: number, data: Buffer) {
    const d = await this.byToken(token);
    if (!d.fetchedAt || !['pending', 'receiving'].includes(d.status)) throw conflict('DISCOVERY_CLOSED', 'This discovery is not accepting uploads');
    if (!Number.isInteger(totalBytes) || totalBytes < 1 || totalBytes > DISCOVERY_MAX_BYTES) throw badRequest('DISCOVERY_TOO_LARGE', 'Export size out of range');
    if (d.expectedBytes !== null && d.expectedBytes !== totalBytes) throw conflict('DISCOVERY_SIZE_CHANGED', 'Export size changed during upload');
    if (!Number.isInteger(part) || part < 0 || part > Math.ceil(totalBytes / DISCOVERY_CHUNK_BYTES)) throw badRequest('DISCOVERY_PART_INVALID', 'Bad part number');
    if (data.length === 0 || data.length > DISCOVERY_CHUNK_BYTES) throw badRequest('DISCOVERY_PART_INVALID', 'Bad part size');
    await this.db.withTenant(d.tenantId, async (tx) => {
      await tx
        .insert(routerDiscoveryParts)
        .values({ discoveryId: d.id, tenantId: d.tenantId, part, data: data.toString('base64') })
        .onConflictDoUpdate({ target: [routerDiscoveryParts.discoveryId, routerDiscoveryParts.part], set: { data: data.toString('base64') } });
      await tx.update(routerDiscoveries).set({ status: 'receiving', expectedBytes: totalBytes }).where(eq(routerDiscoveries.id, d.id));
    });
    return { ok: true };
  }

  /** Assembles the parts, builds the report and encrypts the raw export. */
  async finish(token: string, parts: number, totalBytes: number) {
    const d = await this.byToken(token);
    if (d.status === 'ready' || d.status === 'imported') return { ok: true };
    if (d.status !== 'receiving' || d.expectedBytes !== totalBytes) throw conflict('DISCOVERY_INCOMPLETE', 'Upload is incomplete');
    const failure = await this.db.withTenant(d.tenantId, async (tx) => {
      const rows = await tx.select().from(routerDiscoveryParts).where(eq(routerDiscoveryParts.discoveryId, d.id)).orderBy(asc(routerDiscoveryParts.part));
      const buf = Buffer.concat(rows.map((r) => Buffer.from(r.data, 'base64')));
      const complete = rows.length === parts && rows.every((r, i) => r.part === i) && buf.length === totalBytes;
      let error: { code: string; message: string } | null = null;
      if (!complete) {
        error = { code: 'DISCOVERY_INCOMPLETE', message: 'Upload was incomplete; run the command again.' };
      } else {
        const text = buf.toString('utf8');
        try {
          const report = buildDiscoveryReport(text, this.ourHosts());
          await tx
            .update(routerDiscoveries)
            .set({ status: 'ready', rawEnc: encryptSecret(text, d.tenantId), report: report as unknown as Record<string, unknown>, completedAt: new Date(), error: null })
            .where(eq(routerDiscoveries.id, d.id));
        } catch (err) {
          this.logger.warn({ discoveryId: d.id, err: (err as Error).message }, 'Discovery parse failed');
          error = { code: 'DISCOVERY_UNREADABLE', message: 'Could not read the router configuration.' };
        }
      }
      // Parts are dropped either way: a retry starts from a fresh discovery link.
      if (error) await tx.update(routerDiscoveries).set({ status: 'failed', error: error.message }).where(eq(routerDiscoveries.id, d.id));
      await tx.delete(routerDiscoveryParts).where(eq(routerDiscoveryParts.discoveryId, d.id));
      return error;
    });
    if (failure) throw unprocessable(failure.code, failure.message);
    return { ok: true };
  }

  private toDto(d: DiscoveryRow) {
    return {
      id: d.id,
      nasId: d.nasId,
      status: d.status,
      error: d.error,
      expiresAt: d.expiresAt.toISOString(),
      fetchedAt: d.fetchedAt?.toISOString() ?? null,
      completedAt: d.completedAt?.toISOString() ?? null,
      importedAt: d.importedAt?.toISOString() ?? null,
      importSummary: d.importSummary ?? null,
      createdAt: d.createdAt.toISOString(),
    };
  }

  async list() {
    const rows = await this.db.tx((tx) => tx.select().from(routerDiscoveries).orderBy(desc(routerDiscoveries.createdAt)).limit(20));
    return rows.map((d) => this.toDto(d));
  }

  /** Report plus the takeover plan: profile → suggested plan, and which users already exist. */
  async get(id: string) {
    return this.db.tx(async (tx) => {
      const [d] = await tx.select().from(routerDiscoveries).where(eq(routerDiscoveries.id, id));
      if (!d) throw notFound('Discovery', 'DISCOVERY_NOT_FOUND');
      const report = d.report as unknown as DiscoveryReport | null;
      if (!report) return { discovery: this.toDto(d), report: null, plan: null };

      const tenantPlans = await tx
        .select({ id: plans.id, name: plans.name, speedMbps: plans.speedMbps, price: plans.price })
        .from(plans)
        .where(isNull(plans.deletedAt));
      const usernames = report.pppUsers.map((u) => u.username);
      const existing = usernames.length
        ? new Set((await tx.select({ u: serviceAccounts.username }).from(serviceAccounts).where(inArray(serviceAccounts.username, usernames))).map((r) => r.u))
        : new Set<string>();
      const byName = (n: string) => tenantPlans.find((p) => p.name.toLowerCase() === n.toLowerCase());
      return {
        discovery: this.toDto(d),
        report,
        plan: {
          profiles: report.profiles.map((p) => ({
            profile: p.name,
            suggestedPlanId: (byName(p.name) ?? tenantPlans.find((x) => p.speedMbps !== null && x.speedMbps === p.speedMbps))?.id ?? null,
          })),
          existingUsernames: [...existing],
          plans: tenantPlans,
          cutover: buildCutoverPlan(report),
        },
      };
    });
  }

  /**
   * Imports PPPoE users as customers + service accounts (passwords kept, so nobody reconfigures a
   * router). Idempotent by username; one transaction per user so a bad row can't sink the batch.
   * Sends no SMS: the ISP announces the switch when ready.
   */
  async import(tenantId: string, id: string, input: ImportInput): Promise<ImportSummary> {
    const [d] = await this.db.tx((tx) => tx.select().from(routerDiscoveries).where(eq(routerDiscoveries.id, id)).for('update'));
    if (!d) throw notFound('Discovery', 'DISCOVERY_NOT_FOUND');
    if (!['ready', 'imported'].includes(d.status) || !d.rawEnc) throw conflict('DISCOVERY_NOT_READY', 'Nothing to import yet (or the export was purged)');
    const nasId = input.nasId ?? d.nasId;
    if (!nasId) throw badRequest('NAS_REQUIRED', 'Choose the router these users will connect through');

    const report = d.report as unknown as DiscoveryReport;
    const profileOf = new Map(report.pppUsers.map((u) => [u.username, u.profile ?? 'default']));
    const disabled = new Set(report.pppUsers.filter((u) => u.disabled).map((u) => u.username));
    const passwords = pppPasswords(decryptSecret(d.rawEnc, tenantId));

    const planIds = [...new Set(input.profiles.map((p) => p.planId))];
    const planRows: (typeof plans.$inferSelect)[] = await this.db.tx(async (tx) => {
      const [nas] = await tx.select({ id: nasDevices.id }).from(nasDevices).where(eq(nasDevices.id, nasId));
      if (!nas) throw notFound('Router', 'NAS_NOT_FOUND');
      return planIds.length ? tx.select().from(plans).where(and(inArray(plans.id, planIds), isNull(plans.deletedAt))) : [];
    });
    if (planRows.length !== planIds.length) throw notFound('Plan', 'PLAN_NOT_FOUND');
    const planFor = new Map(input.profiles.map((p) => [p.profile, planRows.find((r) => r.id === p.planId)!]));
    const expiresAt = input.serviceUntil ? new Date(`${input.serviceUntil}T23:59:59+03:00`) : null;
    if (expiresAt && expiresAt <= new Date()) throw badRequest('SERVICE_UNTIL_PAST', 'Choose a date in the future');

    await this.db.tx((tx) => this.entitlements.assertCanAdd(tx, tenantId, 'customers', expiresAt ? input.users.length : 0));
    const summary: ImportSummary = { created: 0, linkedExisting: 0, skippedExisting: 0, errors: [] };
    for (const u of input.users) {
      const fail = (message: string) => summary.errors.push({ username: u.username, message });
      const password = passwords.get(u.username);
      if (password === undefined || !profileOf.has(u.username)) {
        fail('Not found on the router');
        continue;
      }
      const plan = planFor.get(profileOf.get(u.username)!);
      if (!plan) {
        fail(`Choose a package for profile "${profileOf.get(u.username)}"`);
        continue;
      }
      const phone = normalizeKePhone(u.phone);
      if (!phone) {
        fail('Enter a valid Kenyan mobile number');
        continue;
      }
      try {
        const outcome = await this.db.tx((tx) =>
          this.importOne(tx, tenantId, { ...u, phone, password, plan, nasId, expiresAt, disabled: disabled.has(u.username) }),
        );
        summary[outcome]++;
      } catch (err) {
        fail((err as Error).message.slice(0, 200));
      }
    }

    await this.db.tx((tx) =>
      tx
        .update(routerDiscoveries)
        .set({ status: 'imported', importedAt: new Date(), nasId, importSummary: summary as unknown as Record<string, unknown> })
        .where(eq(routerDiscoveries.id, id)),
    );
    return summary;
  }

  private async importOne(
    tx: Tx,
    tenantId: string,
    u: { username: string; phone: string; fullName?: string; password: string; plan: typeof plans.$inferSelect; nasId: string; expiresAt: Date | null; disabled: boolean },
  ): Promise<'created' | 'linkedExisting' | 'skippedExisting'> {
    const [taken] = await tx.select({ id: serviceAccounts.id }).from(serviceAccounts).where(eq(serviceAccounts.username, u.username));
    if (taken) return 'skippedExisting';

    let [customer] = await tx.select().from(customers).where(and(eq(customers.phone, u.phone), isNull(customers.deletedAt)));
    const linked = !!customer;
    if (!customer) {
      [customer] = await tx
        .insert(customers)
        .values({
          tenantId,
          accountNumber: await this.billing.nextAccountNumber(tx, tenantId),
          fullName: (u.fullName?.trim() || u.username).slice(0, 120),
          phone: u.phone,
          status: 'pending',
          notes: 'Imported from router discovery',
        })
        .returning();
    }
    const sub = await this.billing.ensureSubscription(tx, tenantId, customer.id, u.plan.id);
    const live = !!u.expiresAt && !u.disabled;
    if (live && (!sub.expiresAt || sub.expiresAt < u.expiresAt!)) {
      await tx.update(subscriptions).set({ planId: u.plan.id, status: 'active', startedAt: sub.startedAt ?? new Date(), expiresAt: u.expiresAt }).where(eq(subscriptions.id, sub.id));
      await tx.update(customers).set({ status: 'active' }).where(eq(customers.id, customer.id));
    } else if (!live && customer.status !== 'active') {
      await this.billing.ensureInvoiceForPlan(tx, { tenantId, customerId: customer.id, planId: u.plan.id });
    }
    await tx.insert(serviceAccounts).values({
      tenantId,
      customerId: customer.id,
      nasId: u.nasId,
      type: 'pppoe',
      username: u.username,
      passwordEnc: encryptSecret(u.password, tenantId),
      profile: u.plan.serviceProfile ?? null,
      status: live || customer.status === 'active' ? 'active' : 'suspended',
    });
    return linked ? 'linkedExisting' : 'created';
  }

  /** Retention: drop raw exports (they contain every PPP password) after the window. */
  async purgeRaw(): Promise<number> {
    const cutoff = new Date(Date.now() - DISCOVERY_RAW_RETENTION_DAYS * 86_400_000);
    const rows = await this.db.asSystem((tx) =>
      tx
        .update(routerDiscoveries)
        .set({ rawEnc: null })
        .where(and(isNotNull(routerDiscoveries.rawEnc), lt(routerDiscoveries.completedAt, cutoff)))
        .returning({ id: routerDiscoveries.id }),
    );
    // Abandoned uploads never reach completedAt: clear their parts too.
    await this.db.asSystem((tx) => tx.execute(sql`delete from router_discovery_parts p using router_discoveries d where d.id = p.discovery_id and d.expires_at < ${cutoff}`));
    return rows.length;
  }
}
