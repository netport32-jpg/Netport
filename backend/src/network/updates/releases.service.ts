import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { and, eq, ne, sql } from 'drizzle-orm';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { ROUTEROS_CHANNELS, routerosReleases, type RouterOsChannel } from '../../database/schema';
import { changelogSecurity, parseNewest } from './routeros-version';

const MAX_CHANGELOG = 16_000;

/**
 * Polls MikroTik's published release feed (§29.1): the newest version per channel and its
 * changelog, flagged when it fixes security issues. Platform-wide data; one poll serves every ISP.
 */
@Injectable()
export class RouterOsReleasesService {
  private readonly logger = new Logger(RouterOsReleasesService.name);

  constructor(private readonly db: DatabaseService) {}

  private get(path: string) {
    return axios.get<string>(`${env.ROUTEROS_RELEASES_URL.replace(/\/$/, '')}/${path}`, { timeout: 15_000, responseType: 'text', maxContentLength: 256 * 1024, transformResponse: (d: string) => d });
  }

  /** Returns the releases first seen in this poll (callers alert on new security fixes). */
  async poll(): Promise<{ channel: RouterOsChannel; version: string; security: boolean }[]> {
    const fresh: { channel: RouterOsChannel; version: string; security: boolean }[] = [];
    for (const channel of ROUTEROS_CHANNELS) {
      try {
        const newest = parseNewest((await this.get(`NEWESTa7.${channel}`)).data);
        if (!newest) {
          this.logger.warn({ channel }, 'Unexpected RouterOS release feed');
          continue;
        }
        const known = await this.db.asSystem(async (tx) => (await tx.select({ id: routerosReleases.id }).from(routerosReleases).where(and(eq(routerosReleases.channel, channel), eq(routerosReleases.version, newest.version))))[0]);
        let changelog: string | null = null;
        if (!known) changelog = (await this.get(`${encodeURIComponent(newest.version)}/CHANGELOG`).catch(() => ({ data: '' }))).data.slice(0, MAX_CHANGELOG) || null;
        const sec = changelog ? changelogSecurity(changelog) : null;
        await this.db.asSystem(async (tx) => {
          await tx
            .insert(routerosReleases)
            .values({ channel, version: newest.version, releasedAt: newest.releasedAt, changelog, security: sec?.security ?? false, cves: sec?.cves ?? [], latest: true, fetchedAt: new Date() })
            .onConflictDoUpdate({ target: [routerosReleases.channel, routerosReleases.version], set: { latest: true, fetchedAt: new Date() } });
          await tx.update(routerosReleases).set({ latest: false }).where(and(eq(routerosReleases.channel, channel), ne(routerosReleases.version, newest.version), eq(routerosReleases.latest, true)));
        });
        if (!known) fresh.push({ channel, version: newest.version, security: sec?.security ?? false });
      } catch (err) {
        this.logger.warn({ channel, err: (err as Error).message }, 'RouterOS release poll failed');
      }
    }
    return fresh;
  }

  async list() {
    return this.db.asSystem((tx) =>
      tx
        .select({ channel: routerosReleases.channel, version: routerosReleases.version, releasedAt: routerosReleases.releasedAt, security: routerosReleases.security, cves: routerosReleases.cves, latest: routerosReleases.latest })
        .from(routerosReleases)
        .orderBy(sql`${routerosReleases.releasedAt} desc nulls last`)
        .limit(60),
    );
  }

  async changelog(channel: RouterOsChannel, version: string) {
    return this.db.asSystem(async (tx) => (await tx.select({ changelog: routerosReleases.changelog }).from(routerosReleases).where(and(eq(routerosReleases.channel, channel), eq(routerosReleases.version, version))))[0]?.changelog ?? null);
  }
}
