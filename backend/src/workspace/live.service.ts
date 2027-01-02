import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Response } from 'express';
import { and, count, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import { Client } from 'pg';
import type { StaffPrincipal } from '../common/principal';
import { SessionService } from '../auth/session.service';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { approvalRequests, assistantConversations, bulkChanges, connectionRequests, houseMoves, incidents, jobs, payments, tickets } from '../database/schema';
import { getRedis } from '../infra/redis';

const NAV_CACHE_S = 20;
const CHANNEL = 'netport_live';
/** Per-tenant cache of the menu counts; cleared when the tenant's data changes. */
const navCountsKey = (tenantId: string) => `navc:${tenantId}`;
const PING_MS = 25_000;
/** Signed out, suspended or timed out: the stream ends within this time. */
const CHECK_MS = 60_000;
/** Streams end after this long; the console reconnects. */
const STREAM_MAX_MS = 30 * 60_000;

type TenantCounts = { tickets: number; inbox: number; approvals: number; creditApprovals?: number; payments: number; incidents: number; requests?: number; bulk?: number; visitTimes?: number };

/**
 * Menu counts and the live stream. Counts are a handful of indexed COUNTs per ISP, cached in
 * Redis for 20 seconds and cleared whenever something changes, so ten people looking at the
 * console cost one read, not ten. The stream reads no data: database triggers (migration 0043)
 * send "<tenant>:<topic>" with pg_notify on commit, one LISTEN connection per server receives
 * them, and each open console refetches only the lists that topic affects.
 */
@Injectable()
export class LiveService implements OnModuleDestroy {
  private readonly logger = new Logger(LiveService.name);
  private listener: Client | null = null;
  private retryMs = 2_000;
  /** Per ISP, each open console with its session. */
  private readonly clients = new Map<string, Map<Response, string>>();
  private checking: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly sessions: SessionService,
  ) {}

  /** Ends the streams of sign-ins that are over. If the database can't answer, they stay open until the next check. */
  async endSignedOut(): Promise<void> {
    const open = [...this.clients.values()].flatMap((m) => [...m]);
    if (!open.length) return;
    try {
      const ended = await this.sessions.endedOf([...new Set(open.map(([, sessionId]) => sessionId))]);
      for (const [res, sessionId] of open) if (ended.has(sessionId)) res.end();
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'Could not check the sign-ins of live streams');
    }
  }

  onModuleDestroy() {
    if (this.checking) clearInterval(this.checking);
    for (const set of this.clients.values()) for (const res of set.keys()) res.end();
    this.clients.clear();
    const l = this.listener;
    this.listener = null;
    void l?.end().catch(() => undefined);
  }

  private async tenantCounts(tenantId: string): Promise<TenantCounts> {
    const r = getRedis();
    const cached = await r?.get(navCountsKey(tenantId)).catch(() => null);
    if (cached) return JSON.parse(cached) as TenantCounts;
    const out = await this.db.tx(async (tx) => {
      const [[t], [i], [a], [p], [inc], [req], [ca], [vt], [bc], [hm]] = await Promise.all([
        tx.select({ n: count() }).from(tickets).where(and(isNotNull(tickets.needsStaffAt), inArray(tickets.status, ['open', 'in_progress']))),
        tx.select({ n: count() }).from(assistantConversations).where(eq(assistantConversations.status, 'waiting')),
        tx.select({ n: count() }).from(approvalRequests).where(and(eq(approvalRequests.status, 'requested'), eq(approvalRequests.kind, 'extend'), gt(approvalRequests.expiresAt, sql`now()`))),
        tx.select({ n: count() }).from(payments).where(eq(payments.status, 'pending_approval')),
        tx.select({ n: count() }).from(incidents).where(inArray(incidents.status, ['suspected', 'confirmed', 'mitigating'])),
        tx.select({ n: count() }).from(connectionRequests).where(eq(connectionRequests.status, 'new')),
        tx.select({ n: count() }).from(approvalRequests).where(and(eq(approvalRequests.status, 'requested'), eq(approvalRequests.kind, 'credit'), gt(approvalRequests.expiresAt, sql`now()`))),
        tx.select({ n: count() }).from(jobs).where(and(eq(jobs.askedStatus, 'waiting'), inArray(jobs.status, ['open', 'scheduled']))),
        tx.select({ n: count() }).from(bulkChanges).where(and(eq(bulkChanges.status, 'requested'), gt(bulkChanges.expiresAt, sql`now()`))),
        // Waiting for the ISP: an answer, or a visit to book.
        tx.select({ n: count() }).from(houseMoves).where(inArray(houseMoves.status, ['new', 'accepted'])),
      ]);
      return { tickets: t.n, inbox: i.n, approvals: a.n, payments: p.n, incidents: inc.n, requests: req.n + hm.n, creditApprovals: ca.n, visitTimes: vt.n, bulk: bc.n };
    });
    await r?.set(navCountsKey(tenantId), JSON.stringify(out), 'EX', NAV_CACHE_S).catch(() => undefined);
    return out;
  }

  /** Counts per menu link, only for what this person may open. */
  async navCounts(s: StaffPrincipal): Promise<Record<string, number>> {
    const has = (...codes: string[]) => s.isOwner || codes.some((c) => s.permissions.has(c));
    const c = await this.tenantCounts(s.tenantId);
    const out: Record<string, number> = {};
    if (has('tickets.view')) out['/admin/tickets'] = c.tickets;
    if (has('inbox.view')) out['/admin/inbox'] = c.inbox;
    if (has('customers.view', 'requests.manage')) out['/admin/requests'] = c.requests ?? 0;
    if (has('customers.extend', 'payments.approve')) {
      out['/admin/approvals'] = (has('customers.extend') ? c.approvals : 0) + (has('payments.approve') ? (c.creditApprovals ?? 0) : 0);
    }
    if (has('customers.bulk')) out['/admin/customers/changes'] = c.bulk ?? 0;
    if (has('payments.approve')) out['/admin/payments'] = c.payments;
    if (has('network.view', 'network.incidents', 'tickets.view')) out['/admin/incidents'] = c.incidents;
    if (has('jobs.work', 'jobs.view', 'jobs.manage')) {
      // Per person: jobs given to them that they haven't started. Those who plan the visits also
      // see how many customers asked for another time and wait for an answer.
      const plans = has('jobs.manage');
      const [mine] = await this.db.tx((tx) =>
        tx
          .select({ n: count() })
          .from(jobs)
          // A visit of their own with a question is counted once, below.
          .where(and(eq(jobs.assigneeId, s.id), inArray(jobs.status, ['open', 'scheduled']), plans ? sql`${jobs.askedStatus} is distinct from 'waiting'` : undefined)),
      );
      out['/admin/jobs'] = (mine?.n ?? 0) + (plans ? (c.visitTimes ?? 0) : 0);
    }
    return out;
  }

  private relay(payload: string) {
    const i = payload.indexOf(':');
    if (i < 0) return;
    const tenantId = payload.slice(0, i);
    const topic = payload.slice(i + 1);
    getRedis()?.del(navCountsKey(tenantId)).catch(() => undefined);
    const set = this.clients.get(tenantId);
    if (!set?.size) return;
    const line = `data: ${JSON.stringify({ topic })}\n\n`;
    for (const res of set.keys()) res.write(line);
  }

  /** One LISTEN connection per server, opened when the first console connects; reconnects on loss. */
  private ensureListener() {
    if (this.listener) return;
    // security-check: the database is on a private network and signs its own certificate
    const client = new Client({ connectionString: env.DATABASE_URL, ssl: env.DATABASE_SSL ? { rejectUnauthorized: false } : undefined, application_name: 'netport-live', keepAlive: true });
    this.listener = client;
    const lost = (err?: Error) => {
      if (this.listener !== client) return;
      this.listener = null;
      void client.end().catch(() => undefined);
      if (err) this.logger.warn({ err: err.message }, 'Live listener lost; reconnecting');
      if (this.clients.size) setTimeout(() => this.ensureListener(), this.retryMs).unref();
      this.retryMs = Math.min(this.retryMs * 2, 60_000);
    };
    client.on('notification', (m) => m.payload && this.relay(m.payload));
    client.on('error', lost);
    client.on('end', () => lost());
    client
      .connect()
      .then(() => client.query(`LISTEN ${CHANNEL}`))
      .then(() => {
        this.retryMs = 2_000;
      })
      .catch((err: Error) => lost(err));
  }

  /** Server-sent events for one console tab. */
  open(s: StaffPrincipal, res: Response, onClose: (fn: () => void) => void) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write(`retry: 15000\nevent: ready\ndata: {}\n\n`);
    this.ensureListener();
    const set = this.clients.get(s.tenantId) ?? new Map<Response, string>();
    set.set(res, s.sessionId);
    this.clients.set(s.tenantId, set);
    if (!this.checking) {
      this.checking = setInterval(() => void this.endSignedOut(), CHECK_MS);
      this.checking.unref();
    }
    const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
    const max = setTimeout(() => res.end(), STREAM_MAX_MS);
    onClose(() => {
      clearInterval(ping);
      clearTimeout(max);
      set.delete(res);
      if (!set.size) this.clients.delete(s.tenantId);
    });
  }
}
