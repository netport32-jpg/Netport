import { Global, Module } from '@nestjs/common';
import { NetworkController } from './network.controller';
import { NetworkService } from './network.service';
import { AccessQueueService } from './access-queue.service';
import { AccessProcessor } from './access.processor';
import { RouterAdapterFactory } from './adapters';
import { HttpHubClient, HubClient } from './hub.client';
import { RouterOnboardingController } from './router-onboarding.controller';
import { RouterOnboardingService } from './router-onboarding.service';
import { SitesService } from './sites.service';
import { CredentialsService } from './credentials/credentials.service';
import { ReconcilerService } from './reconciler.service';
import { DiscoveryController } from './takeover/discovery.controller';
import { DiscoveryService } from './takeover/discovery.service';
import { RouterOsReleasesService } from './updates/releases.service';
import { RouterUpdatesController } from './updates/router-updates.controller';
import { RouterUpdatesService } from './updates/router-updates.service';
import { IpamController } from './ipam.controller';
import { IpamService } from './ipam.service';

@Global()
@Module({
  controllers: [NetworkController, RouterOnboardingController, DiscoveryController, RouterUpdatesController, IpamController],
  providers: [
    NetworkService,
    AccessQueueService,
    AccessProcessor,
    RouterAdapterFactory,
    SitesService,
    RouterOnboardingService,
    DiscoveryService,
    CredentialsService,
    ReconcilerService,
    RouterOsReleasesService,
    RouterUpdatesService,
    IpamService,
    { provide: HubClient, useClass: HttpHubClient },
  ],
  exports: [NetworkService, AccessQueueService, AccessProcessor, RouterAdapterFactory, RouterOnboardingService, DiscoveryService, CredentialsService, ReconcilerService, HubClient, RouterOsReleasesService, RouterUpdatesService],
})
export class NetworkModule {}
