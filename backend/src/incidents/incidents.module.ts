import { Global, Module } from '@nestjs/common';
import { CorrelatorService } from './correlator.service';
import { IncidentsController, MyIncidentsController } from './incidents.controller';
import { IncidentsService } from './incidents.service';

/** Monitoring → incidents (§8.2). No domain imports: tickets, billing and the portal depend on this, not the reverse. */
@Global()
@Module({
  controllers: [IncidentsController, MyIncidentsController],
  providers: [IncidentsService, CorrelatorService],
  exports: [IncidentsService, CorrelatorService],
})
export class IncidentsModule {}
