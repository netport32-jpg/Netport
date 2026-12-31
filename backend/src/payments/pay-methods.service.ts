import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { TenantSettingsService } from '../tenancy/tenant-settings.service';
import { GatewaysService } from './gateways/gateways.service';
import { PaymentRoutingService } from './payment-routing.service';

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
  ) {}

  async forCustomer(tenantId: string, c: { id: string; accountNumber: string }) {
    // Same routing as STK, so the Paybill shown is the one this subscriber's router collects into.
    const { account } = await this.db.tx((tx) => this.routing.resolve(tx, tenantId, { customerId: c.id }));
    return {
      mpesa: account
        ? {
            type: account.type,
            displayName: account.displayName,
            paybill: account.type === 'paybill' ? account.shortcode : null,
            tillNumber: account.type === 'till' ? (account.tillNumber ?? account.shortcode) : null,
            accountReference: account.type === 'paybill' ? c.accountNumber : null,
            collectionMode: account.collectionMode,
            stkEnabled: account.collectionMode === 'stk_live',
            autoConfirm: account.collectionMode !== 'instructions_only',
          }
        : null,
      banks: (await this.settings.listBankAccounts(tenantId, true)).map((b) => ({ ...b, reference: c.accountNumber })),
      gateways: await this.gateways.enabledFor(tenantId),
      otherMethods: await this.gateways.offlineFor(tenantId, c.accountNumber),
    };
  }
}
