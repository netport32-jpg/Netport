import { Injectable } from '@nestjs/common';
import { badRequest } from '../../common/errors';
import { TenantSettingsService, asDarajaAccount, callbackUrlsFor } from '../../tenancy/tenant-settings.service';
import { decryptSecret } from '../../common/crypto';
import { PaystackClient } from '../paystack/paystack.client';
import { DarajaClient, DarajaError } from './daraja.client';
import { CredentialsUnavailableError, DarajaCredentialResolver } from './credentials';

/** Staff-facing Daraja operations (credential test, C2B URL registration). */
@Injectable()
export class DarajaService {
  constructor(
    private readonly client: DarajaClient,
    private readonly creds: DarajaCredentialResolver,
    private readonly settings: TenantSettingsService,
    private readonly paystack: PaystackClient,
  ) {}

  async testAccount(tenantId: string, accountId: string) {
    const row = await this.settings.getCollectionRow(tenantId, accountId);
    if (row.type === 'paystack') {
      if (!row.paystackSecretKeyEnc) return { ok: false, message: 'Add your Paystack secret key first' };
      try {
        await this.paystack.checkKey(decryptSecret(row.paystackSecretKeyEnc, tenantId));
        return { ok: true, message: 'Paystack secret key is valid' };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Paystack check failed' };
      }
    }
    const account = asDarajaAccount(row);
    try {
      await this.client.getToken(this.creds.resolve(account));
      return { ok: true, message: 'Daraja credentials are valid' };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Credential check failed' };
    }
  }

  async registerC2bForAccount(tenantId: string, accountId: string) {
    const account = asDarajaAccount(await this.settings.getCollectionRow(tenantId, accountId));
    const urls = callbackUrlsFor(account.webhookToken);
    try {
      const res = await this.client.registerC2b(this.creds.resolve(account), {
        shortcode: account.shortcode,
        confirmationUrl: urls.c2bConfirmation,
        validationUrl: urls.c2bValidation,
        responseType: 'Completed',
      });
      await this.settings.markC2bRegistration(tenantId, accountId, null);
      return { ok: true, message: res.description, callbackUrls: urls };
    } catch (err) {
      const message = err instanceof DarajaError || err instanceof CredentialsUnavailableError ? err.message : 'Registration failed';
      await this.settings.markC2bRegistration(tenantId, accountId, message);
      throw badRequest('C2B_REGISTRATION_FAILED', message);
    }
  }
}
