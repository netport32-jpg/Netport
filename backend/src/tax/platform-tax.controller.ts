import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Audit, CurrentOwner, Principals, RequireStepUp } from '../common/decorators';
import { conflict } from '../common/errors';
import { listOf } from '../common/pagination';
import type { PlatformOwnerPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { TaxAccess } from './tax-access.service';
import { TaxPractice } from './tax-practice.service';
import { STAGE_ORDER } from './tax-rules';
import { TaxSellers } from './tax-sellers.service';
import { TaxStages } from './tax-stage.service';
import { connectSchema, detailsSchema, docsSchema, ispSchema, limitSchema, linesSchema, modeSchema, byHandSchema, pauseSchema, periodSchema, proofSchema, retrySchema, stageSchema, stepSchema } from './tax.schemas';

/** NetPort → Tax & eTIMS: who may have tax invoices, the practice run, and NetPort's own invoices to ISPs. */
@Principals('platform_owner')
@Controller('platform/tax')
export class PlatformTaxController {
  constructor(
    private readonly stages: TaxStages,
    private readonly practice: TaxPractice,
    private readonly sellers: TaxSellers,
    private readonly access: TaxAccess,
  ) {}

  @Get()
  overview() {
    return this.stages.overview();
  }

  @RequireStepUp()
  @Audit('tax.stage_set', 'tax_stage')
  @Put('stage')
  stage(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(stageSchema)) b: z.infer<typeof stageSchema>) {
    return this.stages.setStage(b.stage, b.reason, b.withoutChecks, o);
  }

  /** No second confirmation: in an emergency this must work at once. Both ways need a reason and are written down. */
  @Audit('tax.pause_set', 'tax_stage')
  @Put('pause')
  pause(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(pauseSchema)) b: z.infer<typeof pauseSchema>) {
    return this.stages.setPause(b.paused, b.reason, o);
  }

  @Audit('tax.limit_set', 'tax_stage')
  @Put('limit')
  limit(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(limitSchema)) b: z.infer<typeof limitSchema>) {
    return this.stages.setLimit(b.limit, o);
  }

  @Audit('tax.proof_set', 'tax_stage')
  @Put('proofs')
  proof(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(proofSchema)) b: z.infer<typeof proofSchema>) {
    return this.stages.setProof(b.key, b.confirmed, b.note, o);
  }

  @RequireStepUp()
  @Audit('tax.isp_set', 'tenant')
  @Put('isps/:id')
  isp(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(ispSchema)) b: z.infer<typeof ispSchema>) {
    const { reason, ...change } = b;
    return this.stages.setIsp(id, change, reason, o);
  }

  @RequireStepUp()
  @Audit('tax.first_approved', 'tax_seller')
  @HttpCode(200)
  @Post('sellers/:id/approve-first')
  approve(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.stages.approveFirst(id, o);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Audit('tax.practice_started', 'tax_practice_run')
  @HttpCode(200)
  @Post('practice')
  async run(@CurrentOwner() o: PlatformOwnerPrincipal) {
    await this.from('practice');
    return this.practice.start(o.name);
  }

  // ---------------- NetPort as a seller ----------------

  /** Closed by the stage, so that nothing of NetPort's can go out while the owner only practises. */
  private async from(stage: 'practice' | 'netport') {
    const g = await this.access.stage();
    if (STAGE_ORDER[g.stage] < STAGE_ORDER[stage]) throw conflict('TAX_STAGE', stage === 'practice' ? 'Open the stage "Practice" first.' : 'Open the stage "NetPort only" first.');
  }

  @Audit('tax.details_saved', 'tax_seller')
  @Put('own/details')
  async details(@Body(zBody(detailsSchema)) b: z.infer<typeof detailsSchema>) {
    await this.from('netport');
    return this.sellers.saveDetails(null, b);
  }

  @Audit('tax.step_ticked', 'tax_seller')
  @Put('own/steps')
  async step(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(stepSchema)) b: z.infer<typeof stepSchema>) {
    await this.from('netport');
    return this.sellers.saveStep(null, b.step, b.done, o.name);
  }

  @Get('own/lines')
  async lines() {
    return listOf(await this.sellers.lines(await this.sellers.of(null)));
  }

  @Audit('tax.codes_confirmed', 'tax_seller')
  @Put('own/lines')
  async saveLines(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(linesSchema)) b: z.infer<typeof linesSchema>) {
    await this.from('netport');
    return listOf(await this.sellers.saveLines(null, b.lines, o.name));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequireStepUp()
  @Audit('tax.connected', 'tax_seller')
  @Put('own/connection')
  async connect(@Body(zBody(connectSchema)) b: z.infer<typeof connectSchema>) {
    await this.from('netport');
    return this.sellers.connect(null, b.environment, b.apiKey);
  }

  @RequireStepUp()
  @Audit('tax.disconnected', 'tax_seller')
  @Delete('own/connection')
  disconnect() {
    return this.sellers.disconnect(null);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audit('tax.test_sent', 'tax_document')
  @HttpCode(200)
  @Post('own/test')
  async test() {
    await this.from('netport');
    return this.sellers.sendTest(null);
  }

  @RequireStepUp()
  @Audit('tax.mode_set', 'tax_seller')
  @Put('own/mode')
  async mode(@Body(zBody(modeSchema)) b: z.infer<typeof modeSchema>) {
    if (b.mode !== 'off') await this.from('netport');
    return this.sellers.setMode(null, b.mode, b.startDate);
  }

  @Get('own/documents')
  documents(@Query(zBody(docsSchema)) q: z.infer<typeof docsSchema>) {
    return this.sellers.documents(null, q);
  }

  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Audit('tax.exported', 'tax_document')
  @Get('own/documents.csv')
  csv(@Query(zBody(periodSchema)) q: z.infer<typeof periodSchema>) {
    return this.sellers.csv(null, q.from, q.to);
  }

  @Get('own/documents/:id')
  document(@Param('id', ParseUUIDPipe) id: string) {
    return this.sellers.document(null, id);
  }

  @Audit('tax.sent_again', 'tax_document')
  @HttpCode(200)
  @Post('own/documents/:id/retry')
  retry(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(retrySchema)) b: z.infer<typeof retrySchema>) {
    return this.sellers.retry(null, id, b.buyerPin);
  }

  @Audit('tax.entered_by_hand', 'tax_document')
  @HttpCode(200)
  @Post('own/documents/:id/by-hand')
  byHand(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(byHandSchema)) b: z.infer<typeof byHandSchema>) {
    return this.sellers.enterByHand(null, id, { kraNumber: b.kraNumber, issuedAt: new Date(`${b.issuedOn}T09:00:00Z`) });
  }

  @Get('own/days')
  async days() {
    return listOf(await this.sellers.days(null));
  }
}
