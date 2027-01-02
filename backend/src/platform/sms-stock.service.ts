import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AlertsService } from '../alerts/alerts.service';
import { notDemo } from './demo';
import { DatabaseService } from '../database/database.service';
import { PlatformSmsService } from '../messaging/gateways/platform-sms.service';
import { WALLETS } from './platform-insights.service';

const ALERT = 'sms.stock_low';
const LEVEL = 'sms.stock_level:';
const UNREAD = 'sms.stock_unread:';
const DAY_MS = 86_400_000;

/** NetPort buys SMS in bulk and sells them on: is there enough left for what ISPs already paid for? */
@Injectable()
export class SmsStockService {
  constructor(
    private readonly db: DatabaseService,
    private readonly sms: PlatformSmsService,
    private readonly alerts: AlertsService,
  ) {}

  async overview() {
    const old = Date.now() - DAY_MS;
    const before = (at: string | null) => !!at && Date.parse(at) < old;
    const providers = (await this.sms.stock()).map((p) => ({
      ...p,
      low: p.enabled && p.lowSms !== null && p.stockSms !== null && p.stockSms < p.lowSms,
      /** Not known for a day is not the same as fine. */
      unread: p.enabled && p.canAsk && (before(p.failingSince) || before(p.checkedAt)),
    }));
    const { rows } = await this.db.asSystem((tx) =>
      tx.execute<{ cents: string; sms: string }>(sql`
        select coalesce(sum(greatest(b.cents, 0)), 0)::text as cents,
          coalesce(sum(case when b.price > 0 then floor(greatest(b.cents, 0) / b.price) else 0 end), 0)::text as sms
        from ${WALLETS} b join tenants t on t.id = b.tenant_id where t.deleted_at is null and ${notDemo()}`),
    );
    const known = providers.filter((p) => p.enabled && p.stockSms !== null);
    const stockSms = known.length ? Math.floor(known.reduce((n, p) => n + p.stockSms!, 0)) : null;
    const soldSms = Number(rows[0].sms);
    return {
      providers,
      /** Left at every provider that tells us; null when none does. */
      stockSms,
      /** Providers in use that cannot tell us what is left. */
      unknown: providers.filter((p) => p.enabled && p.stockSms === null).map((p) => p.name),
      soldKes: Number(rows[0].cents) / 100,
      soldSms,
      short: stockSms !== null && stockSms < soldSms,
    };
  }

  /** Asks every provider, then tells the owner once when the stock may not cover what was sold. */
  async refresh() {
    await this.sms.refreshStock();
    const o = await this.overview();
    // With a provider that does not say, the real stock may be higher: shown on the page, but nobody is called.
    if (o.short && !o.unknown.length) {
      await this.alerts.notify({
        kind: ALERT,
        key: ALERT,
        ends: 'resolve',
        severity: 'warning',
        title: 'Buy more SMS: stock is below what ISPs already paid for',
        body: `${o.stockSms!.toLocaleString('en-KE')} SMS left at NetPort's providers, and ISPs can still send about ${o.soldSms.toLocaleString('en-KE')}. First step: top up the cheapest provider (Platform, SMS and credits).`,
      });
    } else await this.alerts.resolve(ALERT);
    await this.tellPerProvider(o.providers);
    return o;
  }

  async setLevel(id: string, lowSms: number | null) {
    await this.sms.setStockLevel(id, lowSms);
    const o = await this.overview();
    await this.tellPerProvider(o.providers);
    return o;
  }

  private async tellPerProvider(providers: Awaited<ReturnType<SmsStockService['overview']>>['providers']) {
    const n = (v: number) => Math.floor(v).toLocaleString('en-KE');
    const wanted = new Map<string, { title: string; body: string }>();
    for (const p of providers) {
      if (p.low) wanted.set(LEVEL + p.id, { title: `SMS running low at ${p.name}`, body: `${n(p.stockSms!)} SMS left, and you asked to be told below ${n(p.lowSms!)}. First step: top up at ${p.name}.` });
      if (p.unread) {
        wanted.set(UNREAD + p.id, {
          title: `${p.name} has not said how many SMS are left for a day`,
          body: `The number shown may be wrong${p.error ? `: ${p.error}` : ''}. First step: look at the balance on the provider's website, and check its key in Platform, SMS and credits.`,
        });
      }
    }
    for (const [key, a] of wanted) await this.alerts.notify({ kind: key.slice(0, key.indexOf(':')), key, ends: 'resolve', severity: 'warning', ...a });
    // Solved, switched off or removed.
    for (const key of await this.alerts.open()) if ((key.startsWith(LEVEL) || key.startsWith(UNREAD)) && !wanted.has(key)) await this.alerts.resolve(key);
  }
}
