import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { zBody, zKes, zPhone } from '../common/zod.pipe';
import { MOVE_STATUSES } from '../database/schema';
import { noteSchema, zDay, zWhen } from './connections.dto';
import { MovesService } from './moves.service';

const askSchema = z
  .object({
    area: z.string().trim().min(2).max(80),
    address: z.string().trim().max(200).nullable().optional(),
    lat: z.number().min(-90).max(90).nullable().optional(),
    lng: z.number().min(-180).max(180).nullable().optional(),
    accuracyM: z.number().min(0).max(1_000_000).nullable().optional(),
    moveDate: zDay,
    phone: zPhone,
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
const acceptSchema = z.object({ feeKes: zKes }).strict();
const listSchema = zPageQuery.extend({ status: z.enum(['open', 'all', ...MOVE_STATUSES]).default('open'), search: z.string().trim().max(80).optional() }).strict();
const offerSchema = z.object({ feeKes: zKes.refine((v) => v <= 100_000, 'At most KES 100,000'), note: z.string().trim().max(300).nullable().optional() }).strict();
const cancelSchema = z.object({ reason: z.string().trim().min(3, 'Say why, in a few words').max(300), customerAsked: z.boolean() }).strict();
const bookSchema = z
  .object({ assigneeId: z.uuid().nullable().optional(), scheduledStart: zWhen, scheduledEnd: zWhen, notes: z.string().trim().max(1000).nullable().optional() })
  .strict()
  .refine((b) => !b.scheduledEnd || (!!b.scheduledStart && b.scheduledEnd > b.scheduledStart), { path: ['scheduledEnd'], message: 'The visit must end after it starts' });
const pauseSchema = z.object({ days: z.number().int().min(1).max(90) }).strict();

/** "I'm moving" in the customer app. */
@Principals('subscriber')
@Controller('me/move')
export class MyMoveController {
  constructor(private readonly moves: MovesService) {}

  @Get()
  mine(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.moves.mine(sub);
  }

  @Throttle({ default: { limit: 6, ttl: 3_600_000 } })
  @Post()
  ask(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(askSchema)) b: z.infer<typeof askSchema>) {
    return this.moves.ask(sub, b);
  }

  @HttpCode(200)
  @Post(':id/accept')
  accept(@CurrentSubscriber() sub: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(acceptSchema)) b: z.infer<typeof acceptSchema>) {
    return this.moves.accept(sub, id, b.feeKes);
  }

  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentSubscriber() sub: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.moves.cancelMine(sub, id);
  }
}

/** Moves in "New requests". */
@Controller('house-moves')
export class MovesController {
  constructor(private readonly moves: MovesService) {}

  @RequireAnyPermission('requests.manage', 'customers.view')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal, @Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.moves.list(s, q);
  }

  @RequireAnyPermission('requests.manage', 'customers.view')
  @Get(':id')
  get(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.moves.get(s, id);
  }

  @RequirePermissions('requests.manage')
  @Audit('house_move.offered', 'house_move')
  @HttpCode(200)
  @Post(':id/offer')
  offer(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(offerSchema)) b: z.infer<typeof offerSchema>) {
    return this.moves.offer(s, id, b);
  }

  @RequirePermissions('requests.manage')
  @Audit('house_move.not_covered', 'house_move')
  @HttpCode(200)
  @Post(':id/not-covered')
  notCovered(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(noteSchema)) b: z.infer<typeof noteSchema>) {
    return this.moves.notCovered(s, id, b.note);
  }

  @RequirePermissions('requests.manage')
  @Audit('house_move.cancelled', 'house_move')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(cancelSchema)) b: z.infer<typeof cancelSchema>) {
    return this.moves.cancel(s, id, b);
  }

  @RequirePermissions('requests.manage', 'jobs.manage')
  @HttpCode(200)
  @Post(':id/book')
  book(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(bookSchema)) b: z.infer<typeof bookSchema>) {
    return this.moves.book(s, id, b);
  }

  @RequirePermissions('requests.manage', 'customers.suspend')
  @Audit('house_move.plan_paused', 'house_move')
  @HttpCode(200)
  @Post(':id/pause')
  pause(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(pauseSchema)) b: z.infer<typeof pauseSchema>) {
    return this.moves.pause(s, id, b.days);
  }
}
