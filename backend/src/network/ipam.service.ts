import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNotNull, ne } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { customers, ipPools, serviceAccounts, sites, type IpPoolPurpose } from '../database/schema';
import { badRequest, conflict, notFound } from '../common/errors';
import { inBlock, intToIp, ipToInt, nextFree, overlaps, parseCidr, type Block } from './ipam';

export interface PoolInput {
  name: string;
  cidr: string;
  gateway?: string | null;
  purpose?: IpPoolPurpose;
  siteId?: string | null;
  reserved?: string[];
  notes?: string | null;
}

type Tx = Parameters<Parameters<DatabaseService['withTenant']>[1]>[0];

/**
 * IP address management: the ISP's address blocks, who holds which static address, and the next
 * free one. An address handed to a PPPoE account goes out as Framed-IP-Address at its next login.
 */
@Injectable()
export class IpamService {
  constructor(private readonly db: DatabaseService) {}

  private block(cidr: string): Block {
    const b = parseCidr(cidr);
    if (!b) throw badRequest('BAD_CIDR', 'Use an IPv4 block between /16 and /30, e.g. 41.90.12.0/26');
    return b;
  }

  private addr(ip: string, field = 'Address'): number {
    const n = ipToInt(ip);
    if (n === null) throw badRequest('BAD_IP', `${field} must be an IPv4 address like 41.90.12.10`);
    return n;
  }

  private async assigned(tx: Tx, tenantId: string) {
    return tx
      .select({ id: serviceAccounts.id, ip: serviceAccounts.framedIp, username: serviceAccounts.username, customerId: serviceAccounts.customerId, customerName: customers.fullName })
      .from(serviceAccounts)
      .innerJoin(customers, eq(customers.id, serviceAccounts.customerId))
      .where(and(eq(serviceAccounts.tenantId, tenantId), isNotNull(serviceAccounts.framedIp)));
  }

  /** Addresses that may not be handed out in a pool: reserved, the gateway, and ones in use. */
  private taken(pool: typeof ipPools.$inferSelect, used: { ip: string | null }[]) {
    const set = new Set<number>();
    for (const r of [...pool.reserved, ...(pool.gateway ? [pool.gateway] : [])]) {
      const n = ipToInt(r);
      if (n !== null) set.add(n);
    }
    for (const u of used) {
      const n = u.ip ? ipToInt(u.ip) : null;
      if (n !== null) set.add(n);
    }
    return set;
  }

  async list(tenantId: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const pools = await tx.select({ p: ipPools, siteName: sites.name }).from(ipPools).leftJoin(sites, eq(sites.id, ipPools.siteId)).where(eq(ipPools.tenantId, tenantId)).orderBy(asc(ipPools.name));
      const used = await this.assigned(tx, tenantId);
      const outside = used.filter((u) => {
        const n = u.ip ? ipToInt(u.ip) : null;
        return n !== null && !pools.some(({ p }) => inBlock(parseCidr(p.cidr)!, n));
      });
      return {
        data: pools.map(({ p, siteName }) => {
          const b = parseCidr(p.cidr)!;
          const inPool = used.filter((u) => u.ip && inBlock(b, ipToInt(u.ip) ?? -1));
          const blocked = this.taken(p, []).size;
          const next = nextFree(b, this.taken(p, inPool));
          return {
            id: p.id,
            name: p.name,
            cidr: p.cidr,
            gateway: p.gateway,
            purpose: p.purpose,
            siteId: p.siteId,
            siteName,
            reserved: p.reserved,
            notes: p.notes,
            size: b.size,
            used: inPool.length,
            reservedCount: blocked,
            free: Math.max(0, b.size - inPool.length - blocked),
            nextFree: next === null ? null : intToIp(next),
            firstHost: intToIp(b.firstHost),
            lastHost: intToIp(b.lastHost),
          };
        }),
        /** Static addresses given out that sit in no pool: often typos or old imports. */
        outsidePools: outside.map((u) => ({ ip: u.ip!, serviceAccountId: u.id, username: u.username, customerId: u.customerId, customerName: u.customerName })),
        duplicates: this.duplicates(used),
      };
    });
  }

  private duplicates(used: { ip: string | null; username: string; customerName: string }[]) {
    const by = new Map<string, string[]>();
    for (const u of used) if (u.ip) by.set(u.ip, [...(by.get(u.ip) ?? []), `${u.customerName} (${u.username})`]);
    return [...by.entries()].filter(([, v]) => v.length > 1).map(([ip, holders]) => ({ ip, holders }));
  }

  async detail(tenantId: string, id: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [pool] = await tx.select().from(ipPools).where(and(eq(ipPools.id, id), eq(ipPools.tenantId, tenantId)));
      if (!pool) throw notFound('IP pool', 'POOL_NOT_FOUND');
      const b = parseCidr(pool.cidr)!;
      const used = (await this.assigned(tx, tenantId)).filter((u) => u.ip && inBlock(b, ipToInt(u.ip) ?? -1));
      used.sort((x, y) => (ipToInt(x.ip!) ?? 0) - (ipToInt(y.ip!) ?? 0));
      return { id: pool.id, cidr: pool.cidr, assignments: used.map((u) => ({ ip: u.ip!, serviceAccountId: u.id, username: u.username, customerId: u.customerId, customerName: u.customerName })) };
    });
  }

  private async validate(tx: Tx, tenantId: string, input: PoolInput, exceptId?: string) {
    const b = this.block(input.cidr);
    const others = await tx.select().from(ipPools).where(exceptId ? and(eq(ipPools.tenantId, tenantId), ne(ipPools.id, exceptId)) : eq(ipPools.tenantId, tenantId));
    const clash = others.find((o) => overlaps(parseCidr(o.cidr)!, b));
    if (clash) throw conflict('POOL_OVERLAP', `${b.cidr} overlaps "${clash.name}" (${clash.cidr})`);
    for (const ip of [...(input.reserved ?? []), ...(input.gateway ? [input.gateway] : [])]) {
      if (!inBlock(b, this.addr(ip))) throw badRequest('IP_OUTSIDE_POOL', `${ip} is not inside ${b.cidr}`);
    }
    return b;
  }

  async create(tenantId: string, input: PoolInput) {
    return this.db.withTenant(tenantId, async (tx) => {
      const b = await this.validate(tx, tenantId, input);
      const [row] = await tx
        .insert(ipPools)
        .values({ tenantId, name: input.name, cidr: b.cidr, gateway: input.gateway || null, purpose: input.purpose ?? 'customer_static', siteId: input.siteId ?? null, reserved: [...new Set(input.reserved ?? [])], notes: input.notes || null })
        .returning();
      return row;
    });
  }

  async update(tenantId: string, id: string, input: PoolInput) {
    return this.db.withTenant(tenantId, async (tx) => {
      const b = await this.validate(tx, tenantId, input, id);
      const [row] = await tx
        .update(ipPools)
        .set({ name: input.name, cidr: b.cidr, gateway: input.gateway || null, purpose: input.purpose ?? 'customer_static', siteId: input.siteId ?? null, reserved: [...new Set(input.reserved ?? [])], notes: input.notes || null, updatedAt: new Date() })
        .where(and(eq(ipPools.id, id), eq(ipPools.tenantId, tenantId)))
        .returning();
      if (!row) throw notFound('IP pool', 'POOL_NOT_FOUND');
      return row;
    });
  }

  /** Deleting a pool never takes addresses away from customers; it only stops tracking the block. */
  async remove(tenantId: string, id: string) {
    await this.db.withTenant(tenantId, (tx) => tx.delete(ipPools).where(and(eq(ipPools.id, id), eq(ipPools.tenantId, tenantId))));
    return { ok: true };
  }

  /**
   * Give a PPPoE account a static address: a typed one, or the next free one in a pool. null takes
   * it away (the account then gets a dynamic address). Applies at the customer's next login.
   */
  async assign(tenantId: string, input: { username: string; ip?: string | null; poolId?: string }) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [acct] = await tx
        .select({ id: serviceAccounts.id, type: serviceAccounts.type, framedIp: serviceAccounts.framedIp, customerId: serviceAccounts.customerId })
        .from(serviceAccounts)
        .where(and(eq(serviceAccounts.tenantId, tenantId), eq(serviceAccounts.username, input.username.trim())));
      if (!acct) throw notFound('Service account', 'ACCOUNT_NOT_FOUND');
      if (acct.type !== 'pppoe') throw badRequest('NOT_PPPOE', 'Static addresses are for PPPoE (home) accounts, not hotspot logins');
      let ip: string | null = null;
      if (input.ip) {
        ip = intToIp(this.addr(input.ip));
      } else if (input.poolId) {
        const [pool] = await tx.select().from(ipPools).where(and(eq(ipPools.id, input.poolId), eq(ipPools.tenantId, tenantId)));
        if (!pool) throw notFound('IP pool', 'POOL_NOT_FOUND');
        const b = parseCidr(pool.cidr)!;
        const n = nextFree(b, this.taken(pool, await this.assigned(tx, tenantId)));
        if (n === null) throw conflict('POOL_FULL', `${pool.name} has no free addresses left`);
        ip = intToIp(n);
      }
      if (ip) {
        const [holder] = await tx
          .select({ username: serviceAccounts.username })
          .from(serviceAccounts)
          .where(and(eq(serviceAccounts.tenantId, tenantId), eq(serviceAccounts.framedIp, ip), ne(serviceAccounts.id, acct.id)));
        if (holder) throw conflict('IP_IN_USE', `${ip} is already given to ${holder.username}`);
        const pools = await tx.select().from(ipPools).where(eq(ipPools.tenantId, tenantId));
        const n = ipToInt(ip)!;
        const pool = pools.find((p) => inBlock(parseCidr(p.cidr)!, n));
        if (pool && this.taken(pool, []).has(n)) throw conflict('IP_RESERVED', `${ip} is reserved in ${pool.name}`);
      }
      await tx.update(serviceAccounts).set({ framedIp: ip, updatedAt: new Date() }).where(eq(serviceAccounts.id, acct.id));
      return { serviceAccountId: acct.id, username: input.username.trim(), ip, previous: acct.framedIp };
    });
  }
}
