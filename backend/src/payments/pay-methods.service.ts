import { Injectable } from '@nestjs/common';
import { asc, desc, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { TenantSettingsService } from '../tenancy/tenant-settings.service';
import { GatewaysService, hiddenReason } from './gateways/gateways.service';
import { PaymentLedger, noNotices } from './payment-ledger.service';
import { PaymentRoutingService } from './payment-routing.service';
import { paymentGateways, tenantCollectionAccounts } from '../database/schema';
import { GATEWAYS } from './gateways/gateway-providers';

/** One line of "What customers see" in Settings. */
export interface ShownMethod {
  name: string;
  detail: string | null;
  /** some: only customers on a linked router or site, or with this account set for them. */
  state: 'shown' | 'some' | 'hidden';
  reason: string | null;
}

/**
 * Every way one customer can pay this ISP. The app and the public tracking page both use it, so
 * they always offer the same methods with the same account number. Runs in the tenant's scope.
 */
@Injectable()
export class PayMethodsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly settings: TenantSettingsService,
    private readonly routing: PaymentRoutingService,
    private readonly gateways: GatewaysService,
    private readonly ledger: PaymentLedger,
  ) {}

  async forCustomer(tenantId: string, c: { id: string; accountNumber: string }) {
    // Same routing as STK, so the Paybill shown is the one this subscriber's router collects into.
    const { prompt, manual } = await this.db.tx((tx) => this.routing.resolve(tx, tenantId, { customerId: c.id }));
    const base = manual ?? prompt;
    const methods = {
      mpesa: base
        ? {
            type: base.type,
            displayName: base.displayName,
            paybill: base.type === 'paybill' ? base.shortcode : null,
            tillNumber: base.type === 'till' ? (base.tillNumber ?? base.shortcode) : null,
            accountReference: base.type === 'paybill' ? c.accountNumber : null,
            collectionMode: prompt ? ('stk_live' as const) : base.collectionMode,
            stkEnabled: !!prompt,
            autoConfirm: base.collectionMode !== 'instructions_only',
          }
        : null,
      banks: (await this.settings.listBankAccounts(tenantId, true)).map((b) => ({ ...b, reference: c.accountNumber })),
      gateways: await this.gateways.enabledFor(tenantId),
      otherMethods: await this.gateways.offlineFor(tenantId, c.accountNumber),
    };
    if (!methods.mpesa && !methods.banks.length && !methods.gateways.length && !methods.otherMethods.length) await this.tellIspNothingWorks(tenantId);
    return methods;
  }

  /** At most one email a week. */
  private async tellIspNothingWorks(tenantId: string) {
    const n = noNotices();
    n.isp.push({
      key: `no-pay-method-${tenantId}-${Math.floor(Date.now() / (7 * 86_400_000))}`,
      subject: 'Your customers have no way to pay you',
      text: 'A customer opened a page to pay and no way to pay is switched on. They were shown your phone number instead.\n\nOpen Settings, then Payments. "What customers see" lists every way to pay and why it is hidden.',
    });
    await this.ledger.deliver(tenantId, n);
  }

  /** What customers see, and the reason beside everything they do not. */
  async shownToCustomers(tenantId: string): Promise<ShownMethod[]> {
    const { route, assigned, accounts, gateways } = await this.db.withTenant(tenantId, async (tx) => ({
      route: await this.routing.resolve(tx, tenantId, {}),
      assigned: await this.routing.assigned(tx, tenantId),
      accounts: await tx.select().from(tenantCollectionAccounts).where(eq(tenantCollectionAccounts.tenantId, tenantId)).orderBy(desc(tenantCollectionAccounts.isDefault), asc(tenantCollectionAccounts.createdAt)),
      gateways: await tx.select().from(paymentGateways).where(eq(paymentGateways.tenantId, tenantId)),
    }));
    const out: ShownMethod[] = [];
    const add = (name: string, detail: string | null, reason: string | null, state: ShownMethod['state'] = reason ? 'hidden' : 'shown') => out.push({ name, detail, state, reason });
    const LINKED = 'Only for customers on the routers or sites you linked it to';

    for (const a of accounts) {
      const number = a.type === 'till' ? `Till ${a.tillNumber ?? a.shortcode ?? ''}` : `Paybill ${a.shortcode ?? ''}`;
      const line = (name: string, detail: string, chosen: boolean, missing: string | null) => {
        if (!a.isActive) add(name, detail, 'Switched off');
        else if (missing) add(name, detail, missing);
        else if (chosen) add(name, detail, null);
        else if (assigned.has(a.id)) add(name, detail, LINKED, 'some');
        else add(name, detail, 'Another M-Pesa account is used first. Make this one the default to use it');
      };
      if (a.type !== 'paystack') line(`M-Pesa ${number}`, a.displayName, route.manual?.id === a.id, null);
      line(
        'M-Pesa prompt on the phone',
        a.type === 'paystack' ? 'Through Paystack' : `From ${number}`,
        route.prompt?.id === a.id,
        a.collectionMode === 'stk_live' ? null : a.type === 'paystack' ? 'Prompts are off for this account' : 'Prompts are off. Customers pay to the number by hand',
      );
    }
    if (!accounts.length) add('M-Pesa', null, 'No Paybill, Till or Paystack prompt is set up');

    const banks = await this.settings.listBankAccounts(tenantId);
    for (const b of banks) add(`Bank transfer: ${b.bankName}`, b.accountNumber, b.isActive ? null : 'Switched off');
    if (!banks.length) add('Bank transfer', null, 'No bank account is added');

    for (const g of GATEWAYS) {
      const r = gateways.find((x) => x.provider === g.id);
      add(r?.label || `${g.name}: ${g.defaultLabel}`, r?.config.mode === 'test' ? `${g.name}, test mode: no real money moves` : g.name, r ? hiddenReason(r) : 'Not connected');
    }
    for (const o of await this.gateways.listOffline(tenantId)) add(o.label, o.number, o.enabled ? null : 'Switched off');
    return out;
  }
}
