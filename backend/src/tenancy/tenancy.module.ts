import { Global, Module } from '@nestjs/common';
import { ServicePoliciesController } from './service-policies.controller';
import { OnboardingController } from './onboarding.controller';
import { TenantController } from './tenant.controller';
import { ProvisioningService } from './provisioning.service';
import { TenantSettingsService } from './tenant-settings.service';
import { UploadsService } from '../uploads/uploads.service';
import { LegalService } from './legal.service';

@Global()
@Module({
  controllers: [OnboardingController, TenantController, ServicePoliciesController],
  providers: [ProvisioningService, TenantSettingsService, UploadsService, LegalService],
  exports: [ProvisioningService, TenantSettingsService, UploadsService, LegalService],
})
export class TenancyModule {}
