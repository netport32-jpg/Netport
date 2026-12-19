import { Injectable } from '@nestjs/common';
import { env } from '../../config/env';
import { decryptSecret } from '../../common/crypto';
import type { tenantCollectionAccounts } from '../../database/schema';
import type { DarajaCredentials } from './daraja.client';

type CollectionRow = typeof tenantCollectionAccounts.$inferSelect;

export class CredentialsUnavailableError extends Error {}

/**
 * Where Daraja app credentials come from. The passkey always belongs to the shortcode
 * (issued at Go-Live), so it is stored encrypted per collection account in both modes.
 */
export interface DarajaCredentialProvider {
  readonly mode: 'tenant_app' | 'platform_app';
  resolve(account: CollectionRow): DarajaCredentials;
}

/** ISP brought their own Daraja app: consumer key/secret stored AES-256-GCM encrypted. */
export class TenantAppCredentialProvider implements DarajaCredentialProvider {
  readonly mode = 'tenant_app' as const;
  resolve(account: CollectionRow): DarajaCredentials {
    if (!account.consumerKeyEnc || !account.consumerSecretEnc) {
      throw new CredentialsUnavailableError('Daraja consumer key/secret not configured for this shortcode');
    }
    const tid = account.tenantId;
    return {
      consumerKey: decryptSecret(account.consumerKeyEnc, tid),
      consumerSecret: decryptSecret(account.consumerSecretEnc, tid),
      passkey: account.passkeyEnc ? decryptSecret(account.passkeyEnc, tid) : undefined,
      environment: account.environment,
    };
  }
}

/** NetPort's own Daraja app with the ISP's shortcode linked to it. */
export class PlatformAppCredentialProvider implements DarajaCredentialProvider {
  readonly mode = 'platform_app' as const;
  resolve(account: CollectionRow): DarajaCredentials {
    if (!env.MPESA_PLATFORM_CONSUMER_KEY || !env.MPESA_PLATFORM_CONSUMER_SECRET) {
      throw new CredentialsUnavailableError('Platform Daraja app is not configured');
    }
    return {
      consumerKey: env.MPESA_PLATFORM_CONSUMER_KEY,
      consumerSecret: env.MPESA_PLATFORM_CONSUMER_SECRET,
      passkey: account.passkeyEnc ? decryptSecret(account.passkeyEnc, account.tenantId) : undefined,
      environment: account.environment,
    };
  }
}

@Injectable()
export class DarajaCredentialResolver {
  private readonly providers: Record<string, DarajaCredentialProvider> = {
    tenant_app: new TenantAppCredentialProvider(),
    platform_app: new PlatformAppCredentialProvider(),
  };

  resolve(account: CollectionRow): DarajaCredentials {
    return this.providers[account.credentialMode].resolve(account);
  }
}
