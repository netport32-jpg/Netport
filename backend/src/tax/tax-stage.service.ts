import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { conflict, notFound, unprocessable } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { staffUsers, taxDocuments, taxProofs, taxSellers, taxStage, taxStageLog, tenants, type TaxStage } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { assertNotDemo } from '../platform/demo';
import { TaxAccess } from './tax-access.service';
import { TaxDays } from './tax-days.service';
import { TaxPractice } from './tax-practice.service';
import { TaxSellers, toDocDto } from './tax-sellers.service';
import { CLEAN_DAYS, PROOF_KEYS, PROOFS, STAGE_NAMES, STAGE_ORDER, type ProofKey } from './tax-rules';

export interface StageCheck {
  key: string;
  label: string;
  ok: boolean;
  /** Confirmed by the owner, not measured. */
  byHand: boolean;
  detail: string | null;
}
type By = { name: string };

/** NetPort's owner decides who gets tax invoices, one step at a time. Nothing here happens by itself. */
@Injectable()
export class TaxStages {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: TaxAccess,
    private readonly practice: TaxPractice,
    private readonly days: TaxDays,
    private readonly sellers: TaxSellers,
    private readonly messaging: MessagingService,
  ) {}

  /** What should be true before each stage. */
  private async checks(): Promise<Record<Exclude<TaxStage, 'hidden'>, StageCheck[]>> {
    const proofs = new Map((await this.db.asSystem((tx) => tx.select().from(taxProofs))).map((p) => [p.key, p]));
    const byHand = (stage: TaxStage): StageCheck[] =>
      PROOF_KEYS.filter((k) => PROOFS[k].stage === stage).map((k) => {
        const p = proofs.get(k);
        return { key: k, label: PROOFS[k].label, ok: !!p?.confirmed, byHand: true, detail: p?.confirmed ? `${p.note} (${p.byName}, ${p.updatedAt.toISOString().slice(0, 10)})` : null };
      });
    const [run] = await this.practice.last(1);
    const { own, best } = await this.cleanDays();
    return {
      practice: [{ key: 'nobody', label: 'No ISP can see or reach tax invoices', ok: true, byHand: false, detail: 'Practice uses made-up sales and a made-up KRA.' }],
      netport: [
        { key: 'practice_run', label: 'The last practice run passed', ok: run?.status === 'passed', byHand: false, detail: run ? (run.status === 'running' ? 'A run is going on' : `${run.payments} payments, ${run.status}`) : 'No run yet' },
        ...byHand('netport'),
      ],
      chosen: [{ key: 'own_days', label: `NetPort's own invoices: ${CLEAN_DAYS} days without a difference`, ok: own >= CLEAN_DAYS, byHand: false, detail: `${own} of ${CLEAN_DAYS} days` }, ...byHand('chosen')],
      all: [{ key: 'isp_days', label: `One ISP: ${CLEAN_DAYS} days without a difference`, ok: best >= CLEAN_DAYS, byHand: false, detail: `${best} of ${CLEAN_DAYS} days` }, ...byHand('all')],
    };
  }

  private async cleanDays(): Promise<{ own: number; best: number }> {
    const live = await this.db.asSystem((tx) => tx.select().from(taxSellers).where(isNotNull(taxSellers.firstLiveAt)));
    let own = 0;
    let best = 0;
    for (const s of live) {
      const n = await this.days.cleanDays(s);
      if (s.kind === 'netport') own = n;
      else if (s.kind === 'isp') best = Math.max(best, n);
    }
    return { own, best };
  }

  async overview() {
    const g = await this.access.stage();
    const [checks, runs, log, isps, waitingFirst, netport] = [await this.checks(), await this.practice.last(), await this.log(), await this.isps(), await this.firstOnes(), STAGE_ORDER[g.stage] >= STAGE_ORDER.netport ? await this.sellers.overview(null) : null];
    return { stage: g.stage, paused: g.paused, pauseReason: g.pauseReason, pausedAt: g.pausedAt?.toISOString() ?? null, firstWeekLimit: g.firstWeekLimit, checks, runs, log, isps, waitingFirst, netport };
  }

  private async log() {
    const rows = await this.db.asSystem((tx) => tx.select().from(taxStageLog).orderBy(desc(taxStageLog.createdAt)).limit(50));
    return rows.map((r) => ({ id: r.id, what: r.what, from: r.fromValue, to: r.toValue, reason: r.reason, missing: r.missing, byName: r.byName, at: r.createdAt.toISOString() }));
  }

  /** ISPs that have to do with tax invoices: chosen by name, or set up by themselves. */
  private async isps() {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({
          tenantId: tenants.id,
          name: tenants.name,
          s: taxSellers,
          toFix: sql<number>`(select count(*)::int from tax_documents d where d.seller_id = ${taxSellers.id} and d.environment = 'live' and d.status in ('needs_details', 'refused'))`,
          waiting: sql<number>`(select count(*)::int from tax_documents d where d.seller_id = ${taxSellers.id} and d.environment = 'live' and d.status in ('waiting', 'sent', 'by_hand'))`,
          accepted: sql<number>`(select count(*)::int from tax_documents d where d.seller_id = ${taxSellers.id} and d.environment = 'live' and d.status = 'accepted')`,
          differences: sql<number>`(select count(*)::int from tax_day_checks c where c.seller_id = ${taxSellers.id} and c.differences <> '[]'::jsonb and c.day > current_date - 36)`,
        })
        .from(taxSellers)
        .innerJoin(tenants, eq(tenants.id, taxSellers.tenantId))
        .where(isNull(tenants.deletedAt))
        .orderBy(asc(tenants.name)),
    );
    return rows.map((r) => ({
      tenantId: r.tenantId,
      name: r.name,
      allowed: r.s.allowed,
      mode: r.s.mode,
      environment: r.s.environment,
      everReal: !!r.s.firstLiveAt,
      chargesExcise: r.s.chargesExcise,
      exciseCleared: r.s.exciseCleared,
      problem: r.s.connectionProblem,
      toFix: r.toFix,
      waiting: r.waiting,
      accepted: r.accepted,
      daysWithDifferences: r.differences,
    }));
  }

  /** The first real invoice of a seller, held until the owner has looked at it. */
  private async firstOnes() {
    const rows = await this.db.asSystem((tx) =>
      tx
        .selectDistinctOn([taxSellers.id], { s: taxSellers, name: tenants.name, d: taxDocuments })
        .from(taxSellers)
        .innerJoin(taxDocuments, and(eq(taxDocuments.sellerId, taxSellers.id), eq(taxDocuments.environment, 'live'), eq(taxDocuments.status, 'waiting'), eq(taxDocuments.kind, 'invoice')))
        .leftJoin(tenants, eq(tenants.id, taxSellers.tenantId))
        .where(and(isNull(taxSellers.firstApprovedAt), eq(taxSellers.mode, 'automatic')))
        .orderBy(taxSellers.id, asc(taxDocuments.soldAt), asc(taxDocuments.number)),
    );
    return rows.map((r) => ({ sellerId: r.s.id, name: r.name ?? 'NetPort', document: toDocDto(r.d) }));
  }

  private write(tx: Tx, e: typeof taxStageLog.$inferInsert) {
    return tx.insert(taxStageLog).values(e);
  }

  async setStage(to: TaxStage, reason: string, withoutChecks: boolean, by: By) {
    const checks = await this.checks();
    await this.db.asSystem(async (tx) => {
      const [g] = await tx.select().from(taxStage).where(eq(taxStage.id, 'main')).for('update');
      if (g.stage === to) return;
      const step = STAGE_ORDER[to] - STAGE_ORDER[g.stage];
      if (step > 1) throw conflict('TAX_ONE_STEP', `Go one step at a time. The next step is "${STAGE_NAMES[(Object.keys(STAGE_ORDER) as TaxStage[])[STAGE_ORDER[g.stage] + 1]]}".`);
      const missing = step > 0 && to !== 'hidden' ? checks[to].filter((c) => !c.ok).map((c) => c.label) : [];
      if (missing.length && !withoutChecks) throw unprocessable('TAX_CHECKS_OPEN', 'Some checks are still open.', { missing });
      await tx.update(taxStage).set({ stage: to }).where(eq(taxStage.id, 'main'));
      await this.write(tx, { what: 'stage', fromValue: g.stage, toValue: to, reason, missing, byName: by.name });
    });
    return this.overview();
  }

  async setPause(paused: boolean, reason: string, by: By) {
    const changed = await this.db.asSystem(async (tx) => {
      const [g] = await tx.select().from(taxStage).where(eq(taxStage.id, 'main')).for('update');
      if (g.paused === paused) return false;
      await tx.update(taxStage).set({ paused, pauseReason: paused ? reason : null, pausedAt: paused ? new Date() : null }).where(eq(taxStage.id, 'main'));
      await this.write(tx, { what: 'pause', fromValue: g.paused ? 'paused' : 'running', toValue: paused ? 'paused' : 'running', reason, byName: by.name });
      return true;
    });
    if (changed) await this.tellIsps(paused);
    return this.overview();
  }

  /** Only ISPs whose invoices this stops, and only their owners. */
  private async tellIsps(paused: boolean) {
    const owners = await this.db.asSystem((tx) =>
      tx
        .select({ email: staffUsers.email, tenantId: staffUsers.tenantId })
        .from(staffUsers)
        .innerJoin(taxSellers, eq(taxSellers.tenantId, staffUsers.tenantId))
        .innerJoin(tenants, eq(tenants.id, staffUsers.tenantId))
        .where(and(eq(staffUsers.isOwner, true), eq(staffUsers.status, 'active'), isNotNull(staffUsers.email), eq(taxSellers.mode, 'automatic'), isNull(tenants.demoSince), sql`tax_open(${tenants.id})`)),
    );
    const at = new Date().toISOString();
    for (const o of owners) {
      await this.messaging.queueEmail(
        {
          to: o.email!,
          subject: paused ? 'NetPort has paused tax invoices' : 'Tax invoices are being sent again',
          text: paused
            ? `NetPort has paused sending tax invoices to KRA while we check something.\n\nNothing is lost: new invoices wait in a queue and are sent when the pause ends. Your customers can pay and use their internet as always. You don't need to do anything.\n\nYou can follow them here:\n\n${env.PUBLIC_APP_URL}/admin/tax`
            : `The pause is over. Invoices that waited are being sent to KRA now.\n\nYou can follow them here:\n\n${env.PUBLIC_APP_URL}/admin/tax`,
          buttonLabel: 'See tax invoices',
        },
        `tax-pause:${o.tenantId}:${o.email}:${at}`,
        { tenantId: o.tenantId },
      );
    }
  }

  async setLimit(limit: number, by: By) {
    await this.db.asSystem(async (tx) => {
      const [g] = await tx.select().from(taxStage).where(eq(taxStage.id, 'main')).for('update');
      if (g.firstWeekLimit === limit) return;
      await tx.update(taxStage).set({ firstWeekLimit: limit }).where(eq(taxStage.id, 'main'));
      await this.write(tx, { what: 'limit', fromValue: String(g.firstWeekLimit), toValue: String(limit), reason: 'Most a day in the first week', byName: by.name });
    });
    return this.overview();
  }

  async setProof(key: ProofKey, confirmed: boolean, note: string, by: By) {
    await this.db.asSystem(async (tx) => {
      const row = { confirmed, note, byName: by.name, updatedAt: new Date() };
      await tx.insert(taxProofs).values({ key, ...row }).onConflictDoUpdate({ target: taxProofs.key, set: row });
      await this.write(tx, { what: 'proof', toValue: confirmed ? 'confirmed' : 'taken back', reason: `${PROOFS[key].label}: ${note}`, byName: by.name });
    });
    return this.overview();
  }

  async setIsp(tenantId: string, change: { allowed?: boolean; exciseCleared?: boolean }, reason: string, by: By) {
    const [t] = await this.db.asSystem((tx) => tx.select({ name: tenants.name, deletedAt: tenants.deletedAt }).from(tenants).where(eq(tenants.id, tenantId)));
    if (!t || t.deletedAt) throw notFound('ISP', 'TENANT_NOT_FOUND');
    if (change.allowed || change.exciseCleared) await assertNotDemo(this.db, tenantId, 'it cannot send tax invoices');
    const s = await this.sellers.of(tenantId);
    await this.db.asSystem(async (tx) => {
      await tx.update(taxSellers).set(change).where(eq(taxSellers.id, s.id));
      const said = [change.allowed === undefined ? null : change.allowed ? 'chosen' : 'no longer chosen', change.exciseCleared === undefined ? null : change.exciseCleared ? 'excise checked' : 'excise not checked'].filter(Boolean).join(', ');
      await this.write(tx, { what: 'isp', fromValue: t.name, toValue: said, reason, byName: by.name });
    });
    return this.overview();
  }

  /** The owner looked at the first real invoice and lets this seller's queue go. */
  async approveFirst(sellerId: string, by: By) {
    const open = (await this.firstOnes()).find((f) => f.sellerId === sellerId);
    if (!open) throw notFound('First invoice', 'TAX_FIRST_NOT_FOUND');
    await this.db.asSystem(async (tx) => {
      await tx.update(taxSellers).set({ firstApprovedAt: new Date(), firstApprovedBy: by.name }).where(and(eq(taxSellers.id, sellerId), isNull(taxSellers.firstApprovedAt)));
      await this.write(tx, { what: 'approval', fromValue: open.name, toValue: 'first invoice approved', reason: `${open.document.number}, KES ${open.document.amount}`, byName: by.name });
    });
    return this.overview();
  }
}
